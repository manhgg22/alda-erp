"""Lượt quét định kỳ của từng agent — xác định (không dùng LLM), chạy được cả khi chưa cho phép AI bên ngoài.

Mỗi phát hiện → propose_action với dedupe_key, nên chạy lại nhiều lần không sinh đề xuất trùng.
"""

import hashlib
from datetime import date, datetime
from typing import Any, Callable

from .erp import Gateway, GatewayError


def _h(*parts: Any) -> str:
	return hashlib.sha1("|".join(map(str, parts)).encode()).hexdigest()[:12]


def _days_to(d: str | None) -> int | None:
	if not d:
		return None
	return (datetime.strptime(str(d)[:10], "%Y-%m-%d").date() - date.today()).days


class Sweep:
	def __init__(self, gw: Gateway, trace_id: str | None = None):
		self.gw, self.trace_id = gw, trace_id
		self.created: list[dict] = []
		self.duplicates = 0
		self.errors: list[str] = []
		self.delegated: list[dict] = []

	def propose(self, action_type: str, summary: str, details: str, dedupe: str, **kw: Any):
		try:
			r = self.gw.call("propose_action", action_type=action_type, summary=summary, details=details,
				dedupe_key=f"{self.gw.agent_id}:{dedupe}", trace_id=self.trace_id, model="rule-based", **kw)
		except GatewayError as e:
			self.errors.append(f"propose {dedupe}: {e}")
			return
		if r.get("duplicate"):
			self.duplicates += 1
		else:
			self.created.append({"name": r["name"], "summary": summary, "severity": kw.get("severity", "Cần xử lý")})

	def result(self) -> dict:
		return {"agent": self.gw.agent_id, "created": self.created, "duplicates": self.duplicates, "errors": self.errors,
			"delegated": self.delegated}


# ───────────── từng agent ─────────────
def material(s: Sweep):
	gaps = s.gw.call("mtc_gaps")
	for b in gaps["batches_without_accepted_mtc"]:
		pending = b.get("pending_mtc")
		state = f"MTC {pending['name']} đang ở bước {pending.get('workflow_state')}" if pending else "chưa có MTC nào"
		s.propose("Cảnh báo", f"Heat {b['heat_no'] or b['batch']} ({b['item']}) còn tồn {b['qty']} nhưng chưa có MTC được chấp nhận",
			f"Lô {b['batch']}, nhà cung cấp {b.get('supplier') or '?'}: {state}. Lô này sẽ bị chặn khi xuất cho sản xuất.",
			dedupe=f"mtc-missing-{b['batch']}", reference_doctype="Batch", reference_name=b["batch"],
			severity="Cần xử lý")
	for m in gaps["mtc_waiting_qc"]:
		if m["waiting_days"] >= 2:
			s.propose("Cảnh báo", f"MTC {m['name']} (Heat {m['heat_no']}) chờ QC {m['waiting_days']} ngày",
				f"Vật tư {m['item_code']}. Đề nghị QC kiểm tra và chốt.", dedupe=f"mtc-wait-{m['name']}",
				reference_doctype="Material Test Certificate", reference_name=m["name"])
	for o in s.gw.call("list_active_orders"):
		for wo in s.gw.call("work_order_readiness", project=o["name"]):
			mtc_issues = [i for i in wo["issues"] if "MTC" in i]
			if mtc_issues:
				s.propose("Đề xuất", f"Lệnh {wo['work_order']} ({o['name']}) thiếu vật tư có MTC",
					"; ".join(mtc_issues), dedupe=f"wo-mtc-{wo['work_order']}-{_h(*mtc_issues)}", project=o["name"],
					reference_doctype="Work Order", reference_name=wo["work_order"])


def document(s: Sweep):
	for o in s.gw.call("list_active_orders"):
		d = s.gw.call("dossier_gaps", project=o["name"])
		missing = d.get("missing") or []
		if not missing:
			continue
		due = _days_to(o.get("expected_end_date"))
		sev = "Nghiêm trọng" if due is not None and due <= 14 else "Cần xử lý"
		when = ("chưa có hạn giao" if due is None else f"đã quá hạn giao {-due} ngày" if due < 0 else f"còn {due} ngày đến hạn giao")
		s.propose("Cập nhật hồ sơ", f"Hồ sơ {o['name']} mới đạt {d['completeness']}% ({when})",
			"Còn thiếu:\n- " + "\n- ".join(missing), dedupe=f"dossier-{o['name']}-{_h(*missing)}", project=o["name"],
			reference_doctype="Project Dossier", reference_name=o["name"], severity=sev)
		# A2A: hỏi agent chuyên trách về các hạng mục thuộc phạm vi của họ
		from .a2a import delegate_dossier_gaps
		for r in delegate_dossier_gaps(s.gw, o["name"], missing, s.trace_id):
			(s.errors.append(f"delegate {r['to']}: {r['error']}") if r.get("error") else s.delegated.append(r))


def welding(s: Sweep):
	st = s.gw.call("welding_status", days=30)
	for w in st["wpq_expiring"]:
		s.propose("Cảnh báo", f"WPQ {w['name']} của {w['welder_name']} ({w['welding_process']}) hết hiệu lực {w['valid_until']}",
			"Theo ASME IX QW-322: cần hàn bằng quá trình này hoặc thi lại trước hạn. Mối hàn sau hạn sẽ bị chặn.",
			dedupe=f"wpq-exp-{w['name']}-{w['valid_until']}", reference_doctype="Welder Qualification", reference_name=w["name"])
	for j in st["joints_waiting_nde"]:
		s.propose("Cảnh báo", f"Mối hàn {j['joint_no']} ({j['project']}) chờ NDE {j['nde_method']}",
			"Mối hàn chưa có phiếu NDE; công đoạn hàn và nhập kho thành phẩm sẽ bị chặn.", dedupe=f"nde-wait-{j['name']}",
			project=j["project"], reference_doctype="Weld Joint", reference_name=j["name"])


def engineering(s: Sweep):
	st = s.gw.call("engineering_status")
	for b in st["boms_on_superseded_drawing"]:
		s.propose("Đề xuất", f"BOM {b['name']} theo bản vẽ {b['drawing']} đã bị thay thế bởi {b['superseded_by']}",
			"Lập BOM mới theo bản vẽ hiện hành; lệnh SX mới theo BOM này sẽ bị chặn.", dedupe=f"bom-stale-{b['name']}",
			reference_doctype="BOM", reference_name=b["name"])
	for w in st["draft_work_orders_without_itp"]:
		s.propose("Cảnh báo", f"Lệnh SX nháp {w['name']} ({w['project']}) chưa có ITP",
			"QC cần lập ITP và QM duyệt trước khi phát lệnh.", dedupe=f"wo-noitp-{w['name']}", project=w["project"],
			reference_doctype="Work Order", reference_name=w["name"])
	for d in st["drawings_pending"]:
		age = -(_days_to(str(d["modified"])[:10]) or 0)
		if age >= 3:
			s.propose("Cảnh báo", f"Bản vẽ {d['name']} chờ ở bước '{d['workflow_state']}' {age} ngày",
				f"Khách duyệt: {d['customer_approval']}.", dedupe=f"drawing-wait-{d['name']}-{d['workflow_state']}",
				project=d.get("project"), reference_doctype="Engineering Drawing", reference_name=d["name"])


SWEEPS: dict[str, Callable[[Sweep], None]] = {
	"material-agent": material,
	"document-agent": document,
	"welding-agent": welding,
	"engineering-agent": engineering,
}


def run_sweep(agent_id: str, gw: Gateway | None = None, trace_id: str | None = None) -> dict:
	own = gw is None
	gw = gw or Gateway(agent_id)
	s = Sweep(gw, trace_id)
	try:
		SWEEPS[agent_id](s)
	except GatewayError as e:
		s.errors.append(str(e))
	finally:
		if own:
			gw.close()
	return s.result()
