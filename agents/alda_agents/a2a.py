"""A2A: agent xử lý hộp việc do agent khác giao (Agent Task trong ERPNext).

Luồng: agent A gọi delegate_task → ERPNext kiểm tra danh sách được phép, chống vòng lặp, giới hạn độ sâu →
agent B đọc my_tasks → start_task → làm việc BẰNG QUYỀN CỦA CHÍNH B → complete_task (kèm đề xuất nếu có).

Hai chế độ:
- Không có AI bên ngoài (mặc định): bộ xử lý xác định theo vai trò agent nhận (gọi tool đọc của chính nó).
- Có AI (ALDA_ALLOW_EXTERNAL_LLM=1): Claude đọc yêu cầu + ngữ cảnh và tự chọn tool trong quyền của B.
"""

import json
import logging
from typing import Any, Callable

from .erp import Gateway, GatewayError
from .sweeps import _h

log = logging.getLogger("alda_agents.a2a")


def _project(t: dict) -> str | None:
	return t.get("project") or (t.get("context") or {}).get("project")


def _material(gw: Gateway, t: dict) -> dict:
	ctx = t.get("context") or {}
	out = {"mtc_gaps": gw.call("mtc_gaps", project=_project(t))}
	if ctx.get("heat_no"):
		out["heat_impact"] = gw.call("heat_impact", heat_no=ctx["heat_no"])
	return out


def _welding(gw: Gateway, t: dict) -> dict:
	return {"welding_status": gw.call("welding_status", project=_project(t))}


def _engineering(gw: Gateway, t: dict) -> dict:
	out: dict[str, Any] = {"engineering_status": gw.call("engineering_status")}
	if _project(t):
		out["work_order_readiness"] = gw.call("work_order_readiness", project=_project(t))
	return out


def _document(gw: Gateway, t: dict) -> dict:
	if not _project(t):
		return {"note": "Việc không có mã đơn — không rà được hồ sơ."}
	return {"dossier_gaps": gw.call("dossier_gaps", project=_project(t))}


HANDLERS: dict[str, Callable[[Gateway, dict], dict]] = {
	"material-agent": _material,
	"welding-agent": _welding,
	"engineering-agent": _engineering,
	"document-agent": _document,
}


def _prompt(t: dict) -> str:
	return (f"Việc {t['name']} do {t['from_agent']} giao cho bạn:\n{t['request']}\n"
		f"Mã đơn: {t.get('project') or '-'}. Ngữ cảnh: {json.dumps(t.get('context') or {}, ensure_ascii=False)}\n"
		"Hãy dùng tool của bạn để trả lời ngắn gọn, có số chứng từ làm bằng chứng. Nếu cần người xử lý thì tạo propose_action.")


def process_inbox(agent_id: str, gw: Gateway | None = None, runner: Any = None, limit: int = 20) -> dict:
	"""Xử lý các việc đang mở trong hộp việc. Trả về tóm tắt từng việc."""
	own = gw is None
	gw = gw or Gateway(agent_id)
	done: list[dict] = []
	errors: list[str] = []
	try:
		for t in gw.call("my_tasks", limit=limit) or []:
			name = t["name"]
			try:
				gw.call("start_task", name=name)
				if runner is not None:
					r = runner.run(_prompt(t))
					result: Any = {"answer": r["answer"], "trace_id": r.get("trace_id"), "tools": [c["tool"] for c in r.get("tool_calls", [])]}
				elif agent_id in HANDLERS:
					result = HANDLERS[agent_id](gw, t)
				else:
					gw.call("complete_task", name=name, status="Từ chối",
						result=f"{agent_id} chưa có bộ xử lý xác định; cần bật AI hoặc người xử lý.")
					done.append({"task": name, "status": "Từ chối"})
					continue
				gw.call("complete_task", name=name, result=result)
				done.append({"task": name, "status": "Hoàn thành"})
			except GatewayError as e:
				errors.append(f"{name}: {e}")
				try:
					gw.call("complete_task", name=name, status="Lỗi", result=str(e)[:2000])
				except GatewayError:
					pass
				done.append({"task": name, "status": "Lỗi"})
	except GatewayError as e:
		errors.append(str(e))
	finally:
		if own:
			gw.close()
	log.info("a2a agent=%s processed=%d errors=%d", agent_id, len(done), len(errors))
	return {"agent": agent_id, "processed": done, "errors": errors}


# Hồ sơ thiếu hạng mục nào thì hỏi agent chuyên trách nào.
DOSSIER_ROUTES = [
	("material-agent", ("MTC", "vật liệu", "Heat")),
	("welding-agent", ("WPS", "WPQ", "mối hàn", "NDE")),
	("engineering-agent", ("Bản vẽ", "ITP")),
]


def delegate_dossier_gaps(gw: Gateway, project: str, missing: list[str], trace_id: str | None = None) -> list[dict]:
	"""Agent Hồ sơ giao việc cho agent chuyên trách theo hạng mục còn thiếu (chống trùng theo đơn + hạng mục)."""
	out = []
	for agent, keys in DOSSIER_ROUTES:
		items = [m for m in missing if any(k.lower() in m.lower() for k in keys)]
		if not items:
			continue
		try:
			r = gw.call("delegate_task", to_agent=agent, project=project,
				request=f"Hồ sơ {project} còn thiếu: " + "; ".join(items) + ". Rà nguyên nhân trong phạm vi của bạn và báo lại.",
				request_summary=f"Hồ sơ {project}: thiếu {len(items)} hạng mục thuộc {agent}",
				context={"missing": items}, dedupe_key=f"dossier-a2a-{project}-{agent}-{_h(*items)}",
				trace_id=trace_id)
			out.append({"to": agent, "task": r["name"], "duplicate": r.get("duplicate", False)})
		except GatewayError as e:
			out.append({"to": agent, "error": str(e)})
	return out
