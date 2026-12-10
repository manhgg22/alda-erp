"""Agent hội thoại: vòng lặp tool-use tự viết trên Claude Messages API.

Chọn manual loop (không dùng Tool Runner) vì cần: kiểm soát từng lần gọi tool, gắn trace_id/model/tokens vào
mọi đề xuất, ghi log, và chặn cứng việc gửi dữ liệu ra ngoài khi ALDA chưa đồng ý.
Agent không có tool ghi nào ngoài propose_action — việc duyệt luôn do con người làm trong ERPNext.
"""

import hashlib
import json
import logging
import uuid
from typing import Any

import anthropic

from . import config
from .erp import Gateway, GatewayError
from .tools import claude_tools

log = logging.getLogger("alda_agents.llm")

SYSTEM = """Bạn là một AI agent vận hành của ALDA (Áp Lực Đông Anh) — xưởng chế tạo bình áp lực, bồn chứa, nồi hơi theo ASME.
Bạn làm việc trong ERPNext qua các tool của Agent Gateway.

Nguyên tắc bắt buộc:
- Trả lời bằng tiếng Việt, ngắn gọn, đi thẳng vào số liệu. Ngày dạng DD/MM/YYYY. Mã đơn dạng DA-YYYY-NNNN.
- Chỉ nói theo dữ liệu tool trả về; không bịa mã đơn, số Heat, ngày, tên người. Không có dữ liệu thì nói không có.
- Bạn KHÔNG phê duyệt gì. Bản vẽ, MTC, WPS, nghiệm thu, NDE, thử áp, tuân thủ ASME luôn do người có thẩm quyền quyết.
- Khi phát hiện việc cần xử lý, dùng propose_action để tạo đề xuất chờ duyệt, kèm bằng chứng (số chứng từ). Không tạo
  đề xuất trùng nội dung với đề xuất bạn vừa tạo.
- Trích dẫn tri thức nội bộ thì ghi rõ nguồn (mã tài liệu).
"""


class ExternalLLMDisabled(RuntimeError):
	pass


class AgentRunner:
	def __init__(self, agent_id: str, gateway: Gateway | None = None, client: Any = None, knowledge: Any = None):
		if not config.ALLOW_EXTERNAL_LLM and client is None:
			raise ExternalLLMDisabled(
				"Chưa cho phép gửi dữ liệu ERP ra dịch vụ AI bên ngoài (ALDA_ALLOW_EXTERNAL_LLM=1). "
				"Các lượt quét định kỳ (sweep) vẫn chạy được không cần AI.")
		self.agent_id = agent_id
		self.gw = gateway or Gateway(agent_id)
		self.client = client or anthropic.Anthropic()
		self.knowledge = knowledge
		me = self.gw.call("whoami")["agent"] or {}
		self.profile = me
		self.model = me.get("model") or config.MODEL
		allowed = [t.strip() for t in (me.get("allowed_tools") or "").splitlines() if t.strip()]
		self.tools = claude_tools(allowed)
		# Prompt ổn định trước (cache được), phần riêng của agent sau.
		self.system = [
			{"type": "text", "text": SYSTEM},
			{"type": "text", "text": f"Vai trò của bạn: {me.get('title') or agent_id}.\nPhạm vi: {me.get('description') or ''}\n"
				f"{me.get('instructions') or ''}".strip()},
		]

	# ───── thực thi tool ─────
	def _exec(self, name: str, args: dict, trace_id: str, usage: dict) -> tuple[str, bool]:
		try:
			if name == "search_knowledge" and self.knowledge is not None:
				out = self.knowledge.search(args["query"], int(args.get("limit") or 5))
			else:
				if name == "propose_action":
					# Chống trùng: cùng agent + cùng chứng từ + cùng tóm tắt → không tạo đề xuất mới.
					key = "|".join(str(args.get(k) or "") for k in ("project", "reference_doctype", "reference_name", "summary"))
					args = {"dedupe_key": f"{self.agent_id}:llm-{hashlib.sha1(key.encode()).hexdigest()[:12]}", **args,
						"trace_id": trace_id, "model": self.model, "tokens": usage["output_tokens"]}
				out = self.gw.call(name, **args)
			return json.dumps(out, ensure_ascii=False, default=str)[:60_000], False
		except GatewayError as e:
			return f"Lỗi từ ERPNext: {e}", True
		except Exception as e:  # tool lỗi → trả cho model biết, không làm sập vòng lặp
			log.exception("tool %s", name)
			return f"Lỗi tool {name}: {e}", True

	def run(self, question: str, max_turns: int = 12) -> dict:
		trace_id = uuid.uuid4().hex
		messages: list[dict] = [{"role": "user", "content": question}]
		usage = {"input_tokens": 0, "output_tokens": 0, "cache_read_input_tokens": 0}
		calls: list[dict] = []
		answer, stop = "", None
		for _ in range(max_turns):
			resp = self.client.beta.messages.create(
				model=self.model,
				max_tokens=16000,
				system=self.system,
				tools=self.tools,
				messages=messages,
				output_config={"effort": "medium"},
				cache_control={"type": "ephemeral"},
				betas=["server-side-fallback-2026-07-01"],
				fallbacks="default",
			)
			for k in usage:
				usage[k] += getattr(resp.usage, k, 0) or 0
			stop = resp.stop_reason
			if stop == "refusal":
				answer = "Yêu cầu này bị mô hình từ chối xử lý."
				break
			if stop == "pause_turn":
				messages.append({"role": "assistant", "content": resp.content})
				continue
			messages.append({"role": "assistant", "content": resp.content})
			tool_uses = [b for b in resp.content if b.type == "tool_use"]
			if stop != "tool_use" or not tool_uses:
				answer = "\n".join(b.text for b in resp.content if b.type == "text").strip()
				break
			results = []
			for b in tool_uses:
				args = b.input if isinstance(b.input, dict) else {}
				out, is_err = self._exec(b.name, args, trace_id, usage)
				calls.append({"tool": b.name, "input": args, "error": is_err})
				log.info("agent=%s trace=%s tool=%s error=%s", self.agent_id, trace_id, b.name, is_err)
				results.append({"type": "tool_result", "tool_use_id": b.id, "content": out, **({"is_error": True} if is_err else {})})
			messages.append({"role": "user", "content": results})
		else:
			answer = answer or "Dừng vì vượt quá số vòng gọi tool cho phép."
		return {"agent": self.agent_id, "answer": answer, "trace_id": trace_id, "stop_reason": stop,
			"tool_calls": calls, "usage": usage, "model": self.model}
