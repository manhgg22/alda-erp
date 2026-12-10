"""Agent Gateway — cửa duy nhất để AI agent làm việc với ERPNext.

Nguyên tắc (theo đề xuất kiến trúc):
- Mỗi agent là một User ERPNext riêng, role "ALDA Agent" (không có quyền Submit chứng từ nào).
- Agent chỉ gọi các tool ở đây; mỗi tool phải nằm trong Agent Profile.allowed_tools.
- Tool đọc trả dữ liệu tối thiểu (không SĐT, MST, giá).
- Tool ghi duy nhất là propose_action → tạo Agent Action "Chờ duyệt". Người có thẩm quyền duyệt bằng
  review_action; khi đó hành động được thực hiện dưới quyền của NGƯỜI DUYỆT, không phải agent.
- Mọi lần gọi được ghi log (alda_agent).

Gọi qua REST: POST /api/method/alda_cim.agent_gateway.<tool>  (token API của user agent).
"""

import json

import frappe
from frappe import _
from frappe.utils import add_days, cint, getdate, now_datetime, today

from alda_cim.utils import has_role, in_range, open_ncrs, parse_positions

log = frappe.logger("alda_agent", allow_site=True)

READ_ROLES = ("System Manager", "ALDA Giám đốc", "Quality Manager", "ALDA Trưởng KT")


def _guard(tool):
	"""Kiểm tra người gọi: agent đang bật + tool được phép; hoặc người dùng quản trị (để thử)."""
	user = frappe.session.user
	if user == "Guest":
		frappe.throw(_("Chưa đăng nhập."), frappe.AuthenticationError)
	profile = frappe.db.get_value("Agent Profile", {"erp_user": user}, ["name", "enabled", "allowed_tools"], as_dict=True)
	if profile:
		if not profile.enabled:
			frappe.throw(_("Agent {0} đang bị tắt.").format(profile.name), frappe.PermissionError)
		allowed = {t.strip() for t in (profile.allowed_tools or "").splitlines() if t.strip()}
		if tool not in allowed:
			frappe.throw(_("Agent {0} không được phép dùng tool {1}.").format(profile.name, tool), frappe.PermissionError)
		log.info({"agent": profile.name, "tool": tool})
		return profile.name
	if has_role("ALDA Agent"):
		frappe.throw(_("Tài khoản agent chưa có Agent Profile."), frappe.PermissionError)
	if not has_role(*READ_ROLES):
		frappe.throw(_("Không có quyền dùng Agent Gateway."), frappe.PermissionError)
	log.info({"user": user, "tool": tool})
	return None


# ───────────────────────────── Tool đọc ─────────────────────────────
@frappe.whitelist()
def whoami():
	p = frappe.db.get_value("Agent Profile", {"erp_user": frappe.session.user},
		["name", "title", "description", "allowed_tools", "allowed_actions", "instructions", "model"], as_dict=True)
	if not p and not has_role(*READ_ROLES):
		frappe.throw(_("Không có quyền."), frappe.PermissionError)
	return {"user": frappe.session.user, "agent": p}


@frappe.whitelist()
def list_active_orders():
	_guard("list_active_orders")
	out = []
	for p in frappe.get_all("Project", filters={"status": "Open"}, fields=["name", "project_name", "expected_end_date", "percent_complete"],
			order_by="name desc", limit=200):
		out.append({**p, "next_milestone": _next_milestone(p.name)})
	return out


def _next_milestone(project):
	t = frappe.get_all("Task", filters={"project": project, "status": ["not in", ["Completed", "Cancelled"]]},
		fields=["subject"], order_by="subject asc", limit=1)
	return t[0].subject if t else None


@frappe.whitelist()
def order_status(project):
	_guard("order_status")
	p = frappe.db.get_value("Project", project, ["name", "project_name", "status", "expected_end_date", "percent_complete",
		"sales_order"], as_dict=True)
	if not p:
		frappe.throw(_("Không có mã đơn {0}.").format(project))
	tasks = frappe.get_all("Task", filters={"project": project}, fields=["subject", "status", "completed_on", "exp_end_date"],
		order_by="subject asc")
	late = [t.subject for t in tasks if t.status != "Completed" and t.exp_end_date and getdate(t.exp_end_date) < getdate(today())]
	wos = frappe.get_all("Work Order", filters={"project": project, "docstatus": ["<", 2]},
		fields=["name", "production_item", "status", "qty", "produced_qty", "custom_itp"])
	dossier = frappe.db.get_value("Project Dossier", project, ["completeness", "status"], as_dict=True)
	return {"project": p, "milestones": tasks, "late_milestones": late, "work_orders": wos,
		"open_ncr": open_ncrs(project=project), "dossier": dossier}


@frappe.whitelist()
def mtc_gaps(project=None):
	"""Lô vật tư áp lực còn tồn / đã xuất cho đơn nhưng chưa có MTC được chấp nhận; MTC chờ QC."""
	_guard("mtc_gaps")
	params = {"p": project}
	if project:
		from alda_cim.alda_engineering.doctype.project_dossier.project_dossier import _batches_used
		batches = _batches_used(project)
	else:
		batches = [(r.item, r.name) for r in frappe.db.sql("""
			select b.item, b.name from tabBatch b join tabItem i on i.name=b.item
			where i.custom_requires_mtc=1 and b.disabled=0 and ifnull(b.batch_qty,0) > 0""", params, as_dict=True)]
	missing = []
	for item, batch in batches:
		if not frappe.db.get_value("Item", item, "custom_requires_mtc"):
			continue
		if frappe.db.exists("Material Test Certificate", {"batch_no": batch, "docstatus": 1, "verification_status": "Đã chấp nhận"}):
			continue
		b = frappe.db.get_value("Batch", batch, ["custom_heat_no", "batch_qty", "supplier"], as_dict=True)
		pending = frappe.db.get_value("Material Test Certificate", {"batch_no": batch, "docstatus": 0}, ["name", "workflow_state", "creation"], as_dict=True)
		missing.append({"item": item, "batch": batch, "heat_no": b.custom_heat_no, "qty": b.batch_qty,
			"supplier": b.supplier, "pending_mtc": pending})
	waiting = frappe.get_all("Material Test Certificate", filters={"docstatus": 0, "workflow_state": "Chờ QC"},
		fields=["name", "item_code", "heat_no", "creation"])
	for w in waiting:
		w["waiting_days"] = (getdate(today()) - getdate(w.creation)).days
	return {"batches_without_accepted_mtc": missing, "mtc_waiting_qc": waiting}


@frappe.whitelist()
def work_order_readiness(work_order=None, project=None):
	"""Kiểm tra trước (dry-run) các cổng sẽ chặn lệnh SX: bản vẽ, ITP, MTC, điểm Hold, kiểm tra cuối."""
	_guard("work_order_readiness")
	names = [work_order] if work_order else frappe.get_all("Work Order", filters={"project": project, "docstatus": ["<", 2],
		"status": ["not in", ["Completed", "Stopped", "Closed"]]}, pluck="name")
	out = []
	for name in names:
		wo = frappe.get_doc("Work Order", name)
		issues = []
		needs = frappe.db.get_value("Item", wo.production_item, "custom_requires_drawing")
		if needs:
			dr = frappe.db.get_value("BOM", wo.bom_no, "custom_engineering_drawing")
			d = frappe.db.get_value("Engineering Drawing", dr, ["docstatus", "status", "superseded_by"], as_dict=True) if dr else None
			if not d:
				issues.append(_("BOM {0} chưa gắn bản vẽ").format(wo.bom_no))
			elif d.docstatus != 1 or d.status != "Đang hiệu lực":
				issues.append(_("bản vẽ {0} không còn hiệu lực (thay bởi {1})").format(dr, d.superseded_by))
			itp = wo.get("custom_itp") or frappe.db.get_value("ITP", {"project": wo.project, "item_code": wo.production_item, "docstatus": 1})
			if not itp:
				issues.append(_("chưa có ITP được duyệt"))
			else:
				from alda_cim.gates import _released
				for r in frappe.get_doc("ITP", itp).items:
					if r.point_type.startswith("H") and not _released(itp, r.seq, work_order=name):
						issues.append(_("Hold TT {0} '{1}' chưa giải phóng").format(r.seq, r.activity))
		for it in wo.required_items:
			if not frappe.db.get_value("Item", it.item_code, "custom_requires_mtc"):
				continue
			ok_batches = frappe.db.sql("""select b.name from tabBatch b join `tabMaterial Test Certificate` m on m.batch_no=b.name
				where b.item=%s and m.docstatus=1 and m.verification_status='Đã chấp nhận' and ifnull(b.batch_qty,0)>0""", it.item_code)
			if not ok_batches:
				issues.append(_("vật tư {0}: không có lô tồn kho nào có MTC được chấp nhận").format(it.item_code))
		out.append({"work_order": name, "item": wo.production_item, "status": wo.status, "ready": not issues, "issues": issues})
	return out


@frappe.whitelist()
def dossier_gaps(project):
	_guard("dossier_gaps")
	from alda_cim.alda_engineering.doctype.project_dossier.project_dossier import ensure_dossier
	d = ensure_dossier(project)
	if not d:
		return {"error": _("Chưa có mẫu hồ sơ")}
	d.rebuild()
	d.compute()  # không lưu: agent chỉ đọc
	return {"project": project, "completeness": d.completeness, "status": d.status, "missing": d.missing()}


@frappe.whitelist()
def welding_status(project=None, days=30):
	_guard("welding_status")
	horizon = add_days(today(), cint(days) or 30)
	expiring = frappe.get_all("Welder Qualification", filters={"docstatus": 1, "status": "Còn hiệu lực", "valid_until": ["<=", horizon]},
		fields=["name", "welder", "welder_name", "welding_process", "valid_until"])
	f = {"docstatus": 0}
	if project:
		f["project"] = project
	draft = frappe.get_all("Weld Joint", filters=f, fields=["name", "project", "joint_no", "nde_method", "nde_inspection", "visual_result"])
	waiting_nde = [j for j in draft if j.nde_method != "Không" and not j.nde_inspection]
	return {"wpq_expiring": expiring, "joints_not_closed": draft, "joints_waiting_nde": waiting_nde}


@frappe.whitelist()
def check_welder(welder, wps, position, thickness_mm, on_date=None):
	_guard("check_welder")
	from alda_cim.alda_welding.doctype.weld_joint.weld_joint import find_wpq
	w = frappe.db.get_value("WPS", wps, ["welding_process", "t_min", "t_max", "positions", "status"], as_dict=True)
	if not w:
		frappe.throw(_("Không có WPS {0}").format(wps))
	problems = []
	if w.status != "Đang hiệu lực":
		problems.append(_("WPS không còn hiệu lực"))
	if not in_range(thickness_mm, w.t_min, w.t_max):
		problems.append(_("chiều dày ngoài phạm vi WPS"))
	if position.upper() not in parse_positions(w.positions):
		problems.append(_("tư thế không có trong WPS"))
	wpq, stamp, why = find_wpq(welder, w.welding_process, position, float(thickness_mm), on_date or today())
	if not wpq:
		problems.append(why)
	return {"qualified": not problems, "wpq": wpq, "stamp": stamp, "problems": problems}


@frappe.whitelist()
def engineering_status():
	_guard("engineering_status")
	pending = frappe.get_all("Engineering Drawing", filters={"docstatus": 0},
		fields=["name", "project", "item_code", "workflow_state", "customer_approval", "modified"])
	stale_boms = frappe.db.sql("""select b.name, b.item, d.name drawing, d.superseded_by from tabBOM b
		join `tabEngineering Drawing` d on d.name=b.custom_engineering_drawing
		where b.docstatus=1 and b.is_active=1 and d.status != 'Đang hiệu lực'""", as_dict=True)
	wo_no_itp = frappe.db.sql("""select wo.name, wo.project, wo.production_item from `tabWork Order` wo
		join tabItem i on i.name=wo.production_item
		where wo.docstatus=0 and i.custom_requires_drawing=1 and not exists (
			select 1 from tabITP t where t.project=wo.project and t.item_code=wo.production_item and t.docstatus=1)""", as_dict=True)
	return {"drawings_pending": pending, "boms_on_superseded_drawing": stale_boms, "draft_work_orders_without_itp": wo_no_itp}


@frappe.whitelist()
def search_knowledge(query, limit=5):
	"""Tìm từ khoá trong Knowledge Document (Nội bộ). Tìm ngữ nghĩa (vector) do dịch vụ agents đảm nhiệm."""
	_guard("search_knowledge")
	like = f"%{query}%"
	return frappe.get_all("Knowledge Document", filters={"access_level": "Nội bộ"},
		or_filters={"title": ["like", like], "content": ["like", like], "standard_ref": ["like", like]},
		fields=["name", "title", "category", "standard_ref", "content"], limit=cint(limit) or 5)


@frappe.whitelist()
def list_knowledge(modified_since=None):
	"""Cho dịch vụ agents lập chỉ mục vector (chỉ tài liệu Nội bộ)."""
	_guard("search_knowledge")
	f = {"access_level": "Nội bộ"}
	if modified_since:
		f["modified"] = [">", modified_since]
	return frappe.get_all("Knowledge Document", filters=f, fields=["name", "title", "category", "standard_ref", "content", "modified"])


# ───────────────────────────── Tool ghi: chỉ đề xuất ─────────────────────────────
ACTION_TYPES = ("Cảnh báo", "Đề xuất", "Tạo NCR nháp", "Tạo đề nghị mua nháp", "Tạo phiếu kiểm nháp", "Cập nhật hồ sơ")


@frappe.whitelist()
def propose_action(action_type, summary, details=None, project=None, reference_doctype=None, reference_name=None,
		payload=None, severity="Cần xử lý", dedupe_key=None, trace_id=None, model=None, tokens=0):
	agent = _guard("propose_action")
	if not agent:
		frappe.throw(_("Chỉ tài khoản agent mới tạo đề xuất."), frappe.PermissionError)
	allowed = (frappe.db.get_value("Agent Profile", agent, "allowed_actions") or "").splitlines()
	if action_type not in ACTION_TYPES or action_type not in [a.strip() for a in allowed]:
		frappe.throw(_("Agent {0} không được tạo loại đề xuất {1}.").format(agent, action_type), frappe.PermissionError)
	if dedupe_key:
		dup = frappe.db.get_value("Agent Action", {"dedupe_key": dedupe_key, "status": ["in", ["Chờ duyệt", "Đã ghi nhận"]]})
		if dup:
			return {"name": dup, "duplicate": True}
	if isinstance(payload, (dict, list)):
		payload = json.dumps(payload, ensure_ascii=False)
	doc = frappe.get_doc({
		"doctype": "Agent Action", "agent": agent, "action_type": action_type, "summary": summary[:140],
		"details": details, "project": project, "reference_doctype": reference_doctype, "reference_name": reference_name,
		"proposed_payload": payload, "severity": severity, "dedupe_key": dedupe_key, "trace_id": trace_id,
		"model": model, "tokens": cint(tokens), "status": "Chờ duyệt",
	})
	doc.insert(ignore_permissions=True)
	return {"name": doc.name, "duplicate": False}


REVIEW_ROLES = ("ALDA Giám đốc", "Quality Manager", "ALDA Trưởng KT", "Purchase Manager", "Manufacturing Manager", "System Manager")


@frappe.whitelist()
def review_action(name, decision, note=None):
	"""Người có thẩm quyền duyệt / từ chối đề xuất. decision: approve | reject."""
	if has_role("ALDA Agent") and not has_role("System Manager"):
		frappe.throw(_("Agent không được tự duyệt đề xuất."), frappe.PermissionError)
	if not has_role(*REVIEW_ROLES):
		frappe.throw(_("Bạn không có quyền duyệt đề xuất của agent."), frappe.PermissionError)
	doc = frappe.get_doc("Agent Action", name)
	if doc.status != "Chờ duyệt":
		frappe.throw(_("Đề xuất đã được xử lý ({0}).").format(doc.status))
	doc.reviewed_by = frappe.session.user
	doc.reviewed_on = now_datetime()
	doc.review_note = note
	if decision == "reject":
		doc.status = "Từ chối"
		doc.save(ignore_permissions=True)
		return {"status": doc.status}
	try:
		result = _execute(doc)
		if result:
			doc.result_doctype, doc.result_name = result
			doc.status = "Đã thực hiện"
		else:
			doc.status = "Đã duyệt"
	except Exception as e:
		frappe.db.rollback()
		doc.reload()
		doc.status = "Lỗi"
		doc.error = str(e)[:500]
		doc.reviewed_by = frappe.session.user
		doc.reviewed_on = now_datetime()
	doc.save(ignore_permissions=True)
	return {"status": doc.status, "result": [doc.result_doctype, doc.result_name], "error": doc.error}


def _execute(doc):
	"""Thực hiện đề xuất dưới quyền NGƯỜI DUYỆT (frappe.session.user). Chỉ tạo bản nháp."""
	payload = json.loads(doc.proposed_payload or "{}")
	if doc.action_type == "Tạo NCR nháp":
		ncr = frappe.get_doc({"doctype": "Non Conformance", "procedure": frappe.db.get_value("Quality Procedure", {"name": ["like", "QT-ALDA-08%"]}), "subject": payload.get("subject") or doc.summary,
			"status": "Open", "details": payload.get("details") or doc.details, "custom_project": doc.project,
			"custom_reference_doctype": doc.reference_doctype, "custom_reference_name": doc.reference_name})
		ncr.insert()  # theo quyền người duyệt
		return ("Non Conformance", ncr.name)
	if doc.action_type == "Tạo phiếu kiểm nháp":
		qi = frappe.get_doc({"doctype": "Quality Inspection", "inspection_type": payload.get("inspection_type", "In Process"),
			"reference_type": payload["reference_type"], "reference_name": payload["reference_name"],
			"item_code": payload["item_code"], "quality_inspection_template": payload.get("template"),
			"sample_size": payload.get("sample_size", 1), "custom_project": doc.project,
			"custom_work_order": payload.get("work_order"), "custom_weld_joint": payload.get("weld_joint")})
		qi.insert()
		return ("Quality Inspection", qi.name)
	if doc.action_type == "Tạo đề nghị mua nháp":
		mr = frappe.get_doc({"doctype": "Material Request", "material_request_type": "Purchase",
			"schedule_date": payload.get("schedule_date") or add_days(today(), 7),
			"items": [{"item_code": i["item_code"], "qty": i["qty"], "project": doc.project,
				"schedule_date": payload.get("schedule_date") or add_days(today(), 7)} for i in payload.get("items", [])]})
		mr.insert()
		return ("Material Request", mr.name)
	if doc.action_type == "Cập nhật hồ sơ" and doc.project:
		from alda_cim.alda_engineering.doctype.project_dossier.project_dossier import refresh_dossier
		refresh_dossier(doc.project)
		return ("Project Dossier", doc.project)
	return None


# ═══════════════════════════ Agent Builder ═══════════════════════════
# Tạo agent bằng mô tả hội thoại: AI (Claude) soạn Agent Profile, nhưng CHỈ người có thẩm quyền
# mới bật. Agent không bao giờ được tự tạo hay tự bật agent khác.

BUILDER_ROLES = ("System Manager", "ALDA Giám đốc", "ALDA Trưởng KT")

# Danh mục tool mà một agent mới CÓ THỂ được cấp (tên → mô tả ngắn cho người/AI chọn).
GRANTABLE_TOOLS = {
	"list_active_orders": "Xem danh sách mã đơn đang chạy, % hoàn thành và mốc T0–T9 kế tiếp.",
	"order_status": "Xem trạng thái chi tiết một mã đơn (10 mốc, hồ sơ, NCR).",
	"mtc_gaps": "Tìm lô vật liệu áp lực chưa có chứng chỉ (MTC) được chấp nhận.",
	"work_order_readiness": "Kiểm tra một lệnh sản xuất đã đủ điều kiện chạy chưa (BOM, vật tư, bản vẽ, ITP).",
	"dossier_gaps": "Liệt kê hồ sơ chất lượng còn thiếu của một mã đơn trước khi giao.",
	"welding_status": "Xem tình trạng hàn của một mã đơn (mối hàn, NDE, thợ hàn).",
	"check_welder": "Kiểm tra một thợ hàn có đủ điều kiện (WPQ) cho tư thế/chiều dày theo WPS không.",
	"engineering_status": "Xem tình trạng bản vẽ kỹ thuật và phiên bản của một mã đơn.",
	"search_knowledge": "Tìm trong kho tri thức nội bộ (quy chuẩn, quy trình) đã được cấp phạm vi Nội bộ.",
	"list_knowledge": "Liệt kê tài liệu tri thức nội bộ hiện có.",
	"propose_action": "Tạo đề xuất chờ người duyệt (cảnh báo, NCR nháp, phiếu kiểm nháp...). KHÔNG tự thực hiện.",
	"trace_graph": "Truy vết đồ thị quanh một chứng từ: Heat, MTC, lệnh SX, mã đơn, mối hàn, WPS/WPQ, NDE, thử áp, NCR, hồ sơ.",
	"heat_impact": "Truy hồi theo Heat No.: lô nghi lỗi đã vào lệnh SX, mã đơn, mối hàn, phiếu giao nào.",
	"delegate_task": "Giao việc cho agent khác (A2A) trong danh sách được phép; không chuyển quyền.",
	"my_tasks": "Xem hộp việc được agent khác giao cho mình.",
	"complete_task": "Báo kết quả việc được giao.",
}


def _require_builder():
	"""Người gọi phải là người (có role dựng agent) — KHÔNG phải tài khoản agent."""
	if frappe.db.exists("Agent Profile", {"erp_user": frappe.session.user}):
		frappe.throw(_("Tài khoản agent không được tạo hoặc sửa agent khác."), frappe.PermissionError)
	if not has_role(*BUILDER_ROLES):
		frappe.throw(_("Chỉ người có quyền (System Manager / Giám đốc / Trưởng KT) mới dựng agent."), frappe.PermissionError)


@frappe.whitelist()
def agent_catalog():
	"""Danh mục tool, loại đề xuất và model để dựng agent mới. Dùng cho Agent Builder (AI đọc danh mục này rồi chọn)."""
	_require_builder()
	return {
		"tools": [{"name": k, "description": v} for k, v in GRANTABLE_TOOLS.items()],
		"actions": list(ACTION_TYPES),
		"schedules": ["Không", "Hằng giờ", "Hằng ngày", "Hằng tuần"],
		"default_model": frappe.db.get_single_value("ALDA CIM Settings", "default_agent_model") or "claude-opus-5-5",
	}


def _slugify_agent_id(title):
	import re
	base = re.sub(r"[^a-z0-9]+", "-", (title or "").lower()).strip("-") or "agent"
	if not base.endswith("-agent"):
		base += "-agent"
	name, i = base, 1
	while frappe.db.exists("Agent Profile", name):
		i += 1
		name = f"{base}-{i}"
	return name


@frappe.whitelist()
def draft_agent_profile(spec):
	"""Tạo Agent Profile NHÁP (luôn TẮT) từ bản mô tả do AI soạn hoặc người nhập.

	spec (JSON): {title, description, instructions?, allowed_tools[], allowed_actions[], model?, schedule?,
	              daily_budget_usd?, source_request?, agent_id?}
	Trả về profile đã tạo + danh sách tool/action bị loại vì không có trong danh mục.
	An toàn: chỉ chọn được tool/action trong danh mục; luôn enabled=0; chưa cấp khoá API.
	"""
	_require_builder()
	if isinstance(spec, str):
		spec = json.loads(spec)
	title = (spec.get("title") or "").strip()
	description = (spec.get("description") or "").strip()
	if not title or not description:
		frappe.throw(_("Agent phải có tên (title) và mục tiêu (description)."))

	want_tools = [t.strip() for t in (spec.get("allowed_tools") or []) if t and t.strip()]
	tools = [t for t in want_tools if t in GRANTABLE_TOOLS]
	rejected_tools = [t for t in want_tools if t not in GRANTABLE_TOOLS]
	if not tools:
		frappe.throw(_("Agent phải có ít nhất một tool hợp lệ. Tool hợp lệ: {0}.").format(", ".join(GRANTABLE_TOOLS)))

	want_actions = [a.strip() for a in (spec.get("allowed_actions") or []) if a and a.strip()]
	actions = [a for a in want_actions if a in ACTION_TYPES]
	rejected_actions = [a for a in want_actions if a not in ACTION_TYPES]
	# Nếu được tạo đề xuất mà quên cấp tool propose_action thì bổ sung (và ngược lại cảnh báo nhẹ).
	if actions and "propose_action" not in tools:
		tools.append("propose_action")

	schedule = spec.get("schedule") if spec.get("schedule") in ("Không", "Hằng giờ", "Hằng ngày", "Hằng tuần") else "Không"
	try:
		budget = float(spec.get("daily_budget_usd") or 0)
	except (TypeError, ValueError):
		budget = 0.0
	model = (spec.get("model") or "").strip() or (frappe.db.get_single_value("ALDA CIM Settings", "default_agent_model") or "claude-opus-5-5")

	agent_id = (spec.get("agent_id") or "").strip() or _slugify_agent_id(title)
	email = f"{agent_id}@alda.local"
	if not frappe.db.exists("User", email):
		u = frappe.get_doc({"doctype": "User", "email": email, "first_name": title, "user_type": "System User",
			"send_welcome_email": 0, "language": "vi", "roles": [{"role": "ALDA Agent"}]})
		u.flags.ignore_permissions = True
		u.insert()

	if frappe.db.exists("Agent Profile", agent_id):
		doc = frappe.get_doc("Agent Profile", agent_id)
		doc.enabled = 0  # soạn lại luôn đưa về nháp để người duyệt bật lại
	else:
		doc = frappe.new_doc("Agent Profile")
		doc.agent_id = agent_id
	doc.update({
		"title": title, "enabled": 0, "erp_user": email, "model": model,
		"daily_budget_usd": budget, "description": description,
		"allowed_tools": "\n".join(dict.fromkeys(tools)), "allowed_actions": "\n".join(dict.fromkeys(actions)),
		"schedule": schedule, "instructions": (spec.get("instructions") or "").strip(),
		"created_via": "Soạn bằng AI", "source_request": (spec.get("source_request") or "")[:500],
	})
	doc.flags.ignore_permissions = True
	doc.save()
	log.info({"builder": frappe.session.user, "drafted_agent": agent_id})
	return {
		"agent_id": agent_id, "enabled": 0, "allowed_tools": tools, "allowed_actions": actions,
		"rejected_tools": rejected_tools, "rejected_actions": rejected_actions,
		"note": _("Agent '{0}' đã được tạo ở trạng thái TẮT. Người có thẩm quyền cần bật và cấp khoá API trước khi dùng.").format(agent_id),
	}


# ═══════════════════════════ Đồ thị tri thức (digital thread) ═══════════════════════════
@frappe.whitelist()
def trace_graph(doctype, name, depth=2, fmt="json"):
	"""Mở rộng đồ thị quanh một chứng từ: Heat ↔ MTC ↔ lệnh SX ↔ mã đơn ↔ mối hàn ↔ WPS/WPQ ↔ NDE/thử áp ↔ NCR ↔ hồ sơ."""
	_guard("trace_graph")
	from alda_cim import knowledge_graph as kg
	g = kg.trace(doctype, name, depth)
	if fmt == "mermaid":
		return {"start": g["start"], "mermaid": kg.to_mermaid(g), "truncated": g["truncated"]}
	return g


@frappe.whitelist()
def heat_impact(heat_no):
	"""Truy hồi theo Heat No.: lô nghi lỗi đã đi vào lệnh SX, mã đơn, mối hàn, phiếu giao nào."""
	_guard("heat_impact")
	from alda_cim.knowledge_graph import heat_impact as impact
	return impact(heat_no)


# ═══════════════════════════ A2A: agent giao việc cho agent ═══════════════════════════
# Nguyên tắc: giao việc KHÔNG chuyển quyền. Agent nhận chỉ dùng tool / loại đề xuất của chính nó, và mọi
# thay đổi dữ liệu vẫn phải qua propose_action → người duyệt. Chống vòng lặp + giới hạn độ sâu chuỗi.

A2A_MAX_DEPTH = 3
A2A_MAX_OPEN_PER_PAIR = 20
OPEN_TASK = ("Mới", "Đang xử lý")


def _lines(s):
	return [x.strip() for x in (s or "").splitlines() if x.strip()]


def _agent_only(tool):
	me = _guard(tool)
	if not me:
		frappe.throw(_("Chỉ tài khoản agent mới dùng được tool {0}.").format(tool), frappe.PermissionError)
	return me


@frappe.whitelist()
def agent_cards():
	"""Danh bạ agent kiểu A2A Agent Card: agent nào làm gì, có kỹ năng (tool) nào, mình được giao việc cho ai."""
	me = _guard("delegate_task")
	mine = _lines(frappe.db.get_value("Agent Profile", me, "can_delegate_to")) if me else None
	cards = []
	for p in frappe.get_all("Agent Profile", filters={"enabled": 1}, fields=["name", "title", "description", "allowed_tools"]):
		if p.name == me:
			continue
		cards.append({"agent_id": p.name, "name": p.title, "description": p.description,
			"skills": [t for t in _lines(p.allowed_tools) if t in TASK_SKILLS], "accepts_tasks": True,
			"can_delegate": mine is None or p.name in mine})
	return {"me": me, "agents": cards}


# Kỹ năng hiển thị trên Agent Card (tool nghiệp vụ, không gồm tool A2A).
TASK_SKILLS = ("list_active_orders", "order_status", "mtc_gaps", "work_order_readiness", "dossier_gaps", "welding_status",
	"check_welder", "engineering_status", "search_knowledge", "trace_graph", "heat_impact", "propose_action")


@frappe.whitelist()
def delegate_task(to_agent, request, request_summary=None, project=None, reference_doctype=None, reference_name=None,
		context=None, parent_task=None, dedupe_key=None, trace_id=None):
	me = _agent_only("delegate_task")
	if to_agent == me:
		frappe.throw(_("Agent không tự giao việc cho chính mình."))
	if to_agent not in _lines(frappe.db.get_value("Agent Profile", me, "can_delegate_to")):
		frappe.throw(_("Agent {0} không được phép giao việc cho {1}.").format(me, to_agent), frappe.PermissionError)
	target = frappe.db.get_value("Agent Profile", to_agent, ["enabled"], as_dict=True)
	if not target:
		frappe.throw(_("Không có agent {0}.").format(to_agent))
	if not target.enabled:
		frappe.throw(_("Agent {0} đang tắt, không nhận việc.").format(to_agent))
	request = (request or "").strip()
	if not request:
		frappe.throw(_("Phải ghi nội dung giao việc."))

	depth, chain = 0, [me]
	if parent_task:
		p = frappe.db.get_value("Agent Task", parent_task, ["to_agent", "depth", "chain", "status"], as_dict=True)
		if not p or p.to_agent != me:
			frappe.throw(_("Chỉ được giao tiếp việc con từ việc mình đang được giao."), frappe.PermissionError)
		if p.status not in OPEN_TASK:
			frappe.throw(_("Việc cha {0} đã đóng ({1}).").format(parent_task, p.status))
		depth = cint(p.depth) + 1
		chain = _lines(p.chain) + [me]
	if depth >= A2A_MAX_DEPTH:
		frappe.throw(_("Chuỗi giao việc quá sâu (tối đa {0} cấp).").format(A2A_MAX_DEPTH))
	if to_agent in chain:
		frappe.throw(_("Giao việc tạo vòng lặp: {0} đã có trong chuỗi {1}.").format(to_agent, " → ".join(chain)))

	if dedupe_key:
		dup = frappe.db.get_value("Agent Task", {"dedupe_key": dedupe_key, "status": ["in", OPEN_TASK]})
		if dup:
			return {"name": dup, "duplicate": True}
	if frappe.db.count("Agent Task", {"from_agent": me, "to_agent": to_agent, "status": ["in", OPEN_TASK]}) >= A2A_MAX_OPEN_PER_PAIR:
		frappe.throw(_("{0} đã có {1} việc chưa xong giao cho {2} — chờ xử lý bớt.").format(me, A2A_MAX_OPEN_PER_PAIR, to_agent))
	if isinstance(context, (dict, list)):
		context = json.dumps(context, ensure_ascii=False)
	elif context:
		json.loads(context)  # phải là JSON hợp lệ
	doc = frappe.get_doc({"doctype": "Agent Task", "from_agent": me, "to_agent": to_agent, "status": "Mới",
		"request_summary": (request_summary or request)[:140], "request": request, "context": context,
		"project": project, "reference_doctype": reference_doctype, "reference_name": reference_name,
		"parent_task": parent_task, "depth": depth, "chain": "\n".join(chain + [to_agent]),
		"dedupe_key": dedupe_key, "trace_id": trace_id})
	doc.insert(ignore_permissions=True)
	log.info({"a2a": "delegate", "from": me, "to": to_agent, "task": doc.name})
	return {"name": doc.name, "duplicate": False, "depth": depth}


@frappe.whitelist()
def my_tasks(status=None, limit=20):
	"""Hộp việc của agent: việc được giao cho mình (mặc định: Mới + Đang xử lý)."""
	me = _agent_only("my_tasks")
	flt = {"to_agent": me, "status": status if status else ["in", OPEN_TASK]}
	rows = frappe.get_all("Agent Task", filters=flt, order_by="creation asc", limit=cint(limit) or 20,
		fields=["name", "from_agent", "status", "request_summary", "request", "context", "project",
			"reference_doctype", "reference_name", "parent_task", "depth", "trace_id"])
	for r in rows:
		r.context = json.loads(r.context) if r.context else None
	return rows


@frappe.whitelist()
def start_task(name):
	me = _agent_only("my_tasks")
	t = frappe.get_doc("Agent Task", name)
	if t.to_agent != me:
		frappe.throw(_("Việc {0} không giao cho {1}.").format(name, me), frappe.PermissionError)
	if t.status == "Mới":
		t.db_set("status", "Đang xử lý")
	return {"name": name, "status": t.status if t.status != "Mới" else "Đang xử lý"}


@frappe.whitelist()
def complete_task(name, result, status="Hoàn thành", result_action=None):
	me = _agent_only("complete_task")
	t = frappe.get_doc("Agent Task", name)
	if t.to_agent != me:
		frappe.throw(_("Chỉ agent được giao mới báo kết quả việc {0}.").format(name), frappe.PermissionError)
	if t.status not in OPEN_TASK:
		frappe.throw(_("Việc {0} đã đóng ({1}).").format(name, t.status))
	if status not in ("Hoàn thành", "Từ chối", "Lỗi"):
		frappe.throw(_("Trạng thái kết thúc không hợp lệ: {0}.").format(status))
	if result_action and frappe.db.get_value("Agent Action", result_action, "agent") != me:
		frappe.throw(_("Đề xuất {0} không phải của {1}.").format(result_action, me), frappe.PermissionError)
	if isinstance(result, (dict, list)):
		result = json.dumps(result, ensure_ascii=False, default=str)
	t.update({"status": status, "result": (result or "")[:20000], "result_action": result_action, "completed_on": now_datetime()})
	t.flags.ignore_permissions = True
	t.save()
	log.info({"a2a": "complete", "agent": me, "task": name, "status": status})
	return {"name": name, "status": status}


@frappe.whitelist()
def task_status(name):
	"""Agent giao hoặc agent nhận xem tiến độ / kết quả một việc."""
	me = _guard("delegate_task")
	t = frappe.db.get_value("Agent Task", name, ["name", "from_agent", "to_agent", "status", "request_summary", "result",
		"result_action", "completed_on", "depth"], as_dict=True)
	if not t:
		frappe.throw(_("Không có việc {0}.").format(name))
	if me and me not in (t.from_agent, t.to_agent):
		frappe.throw(_("Không có quyền xem việc {0}.").format(name), frappe.PermissionError)
	return t
