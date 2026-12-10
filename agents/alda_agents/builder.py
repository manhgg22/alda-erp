"""Agent Builder: tạo agent bằng mô tả hội thoại.

Người quản trị mô tả bằng tiếng Việt ("Tạo một agent theo dõi hồ sơ vật liệu, được xem đơn và khoảng
trống MTC, được đề xuất mở NCR nhưng phải chờ người duyệt"). Claude đọc DANH MỤC tool/action thật của
Agent Gateway rồi soạn một Agent Profile. Bản nháp luôn ở trạng thái TẮT; người có thẩm quyền mới bật.

An toàn:
- Chỉ gửi ra ngoài danh mục tool (tên + mô tả chung) và mô tả của người dùng — KHÔNG gửi dữ liệu nghiệp vụ.
- Claude chỉ được chọn tool/action trong danh mục; thứ lạ bị loại ở cả đây và ở ERPNext (phòng thủ 2 lớp).
- Builder không tự bật agent và không tự cấp khoá API.
"""

import json
import logging
import re
from typing import Any

import anthropic

from . import config
from .erp import Gateway
from .llm import ExternalLLMDisabled

log = logging.getLogger("alda_agents.builder")

SYSTEM = """Bạn là trợ lý cấu hình cho ALDA (Áp Lực Đông Anh). Nhiệm vụ: biến mô tả bằng lời của người quản trị
thành một hồ sơ Agent (Agent Profile) cho hệ ERPNext.

Quy tắc bắt buộc:
- CHỈ chọn tool trong DANH MỤC được cung cấp. Không bịa tên tool. Nếu việc cần "đề xuất/ tạo nháp" thì phải
  có tool propose_action và khai báo allowed_actions tương ứng.
- CHỈ chọn allowed_actions trong danh mục action được cung cấp.
- Agent là loại CHỈ ĐỌC + ĐỀ XUẤT: không bao giờ tự phê duyệt, tự chốt chứng từ. Viết điều này vào instructions.
- title ngắn gọn tiếng Việt; description nêu rõ mục tiêu & phạm vi; instructions là system prompt tiếng Việt,
  nhắc nguyên tắc chỉ đọc, chỉ nói theo dữ liệu, ngày DD/MM/YYYY, mã đơn DA-YYYY-NNNN.
- Chọn tool TỐI THIỂU đủ dùng, không cấp thừa quyền.

Chỉ trả về JSON đúng schema, không kèm chữ nào khác:
{"title": str, "description": str, "instructions": str,
 "allowed_tools": [str], "allowed_actions": [str],
 "schedule": "Không|Hằng giờ|Hằng ngày|Hằng tuần", "daily_budget_usd": number}
"""


def _extract_json(text: str) -> dict:
	"""Lấy object JSON đầu tiên trong câu trả lời (phòng khi model kèm chữ)."""
	text = text.strip()
	if text.startswith("```"):
		text = re.sub(r"^```[a-zA-Z]*\n|\n```$", "", text).strip()
	try:
		return json.loads(text)
	except json.JSONDecodeError:
		m = re.search(r"\{.*\}", text, re.DOTALL)
		if not m:
			raise ValueError("Claude không trả về JSON hợp lệ.")
		return json.loads(m.group(0))


def validate_spec(raw: dict, catalog: dict) -> dict:
	"""Lọc spec theo danh mục thật: bỏ tool/action lạ. Trả về spec sạch + cảnh báo."""
	tool_names = {t["name"] for t in catalog.get("tools", [])}
	action_names = set(catalog.get("actions", []))
	schedules = set(catalog.get("schedules", ["Không", "Hằng giờ", "Hằng ngày", "Hằng tuần"]))

	want_tools = [t.strip() for t in (raw.get("allowed_tools") or []) if isinstance(t, str) and t.strip()]
	tools = [t for t in dict.fromkeys(want_tools) if t in tool_names]
	rejected_tools = [t for t in want_tools if t not in tool_names]

	want_actions = [a.strip() for a in (raw.get("allowed_actions") or []) if isinstance(a, str) and a.strip()]
	actions = [a for a in dict.fromkeys(want_actions) if a in action_names]
	rejected_actions = [a for a in want_actions if a not in action_names]
	if actions and "propose_action" not in tools and "propose_action" in tool_names:
		tools.append("propose_action")

	schedule = raw.get("schedule") if raw.get("schedule") in schedules else "Không"
	try:
		budget = float(raw.get("daily_budget_usd") or 0)
	except (TypeError, ValueError):
		budget = 0.0

	spec = {
		"title": (raw.get("title") or "").strip(),
		"description": (raw.get("description") or "").strip(),
		"instructions": (raw.get("instructions") or "").strip(),
		"allowed_tools": tools,
		"allowed_actions": actions,
		"schedule": schedule,
		"daily_budget_usd": budget,
	}
	warnings = []
	if rejected_tools:
		warnings.append("Bỏ tool không có trong danh mục: " + ", ".join(rejected_tools))
	if rejected_actions:
		warnings.append("Bỏ action không có trong danh mục: " + ", ".join(rejected_actions))
	if not spec["title"] or not spec["description"]:
		warnings.append("Thiếu title hoặc description.")
	if not spec["allowed_tools"]:
		warnings.append("Chưa chọn được tool hợp lệ nào.")
	return {"spec": spec, "warnings": warnings}


class AgentBuilder:
	"""gateway: phải là phiên của NGƯỜI có quyền dựng agent (không phải token agent)."""

	def __init__(self, gateway: Gateway, client: Any = None):
		if not config.ALLOW_EXTERNAL_LLM and client is None:
			raise ExternalLLMDisabled(
				"Agent Builder cần Claude (ALDA_ALLOW_EXTERNAL_LLM=1). Chỉ gửi danh mục tool + mô tả, không gửi dữ liệu nghiệp vụ.")
		self.gw = gateway
		self.client = client or anthropic.Anthropic()
		self.model = config.MODEL

	def draft(self, description: str) -> dict:
		"""Soạn spec từ mô tả (chưa ghi vào ERPNext). Trả {spec, warnings, catalog}."""
		catalog = self.gw.call("agent_catalog")
		tool_lines = "\n".join(f"- {t['name']}: {t['description']}" for t in catalog["tools"])
		action_lines = "\n".join(f"- {a}" for a in catalog["actions"])
		prompt = (f"DANH MỤC TOOL:\n{tool_lines}\n\nDANH MỤC LOẠI ĐỀ XUẤT (allowed_actions):\n{action_lines}\n\n"
			f"Lịch chạy hợp lệ: {', '.join(catalog['schedules'])}\n\nMÔ TẢ CỦA NGƯỜI QUẢN TRỊ:\n{description}")
		resp = self.client.messages.create(
			model=self.model, max_tokens=2000, system=SYSTEM,
			messages=[{"role": "user", "content": prompt}])
		text = "".join(b.text for b in resp.content if getattr(b, "type", None) == "text")
		result = validate_spec(_extract_json(text), catalog)
		result["spec"]["source_request"] = description[:500]
		result["catalog"] = catalog
		log.info("drafted agent spec: tools=%s actions=%s warnings=%s",
			result["spec"]["allowed_tools"], result["spec"]["allowed_actions"], result["warnings"])
		return result

	def create(self, description: str) -> dict:
		"""Soạn rồi ghi Agent Profile NHÁP (TẮT) vào ERPNext. Trả kết quả từ gateway + cảnh báo."""
		drafted = self.draft(description)
		out = self.gw.call("draft_agent_profile", spec=drafted["spec"])
		out["warnings"] = drafted["warnings"]
		return out
