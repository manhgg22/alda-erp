"""Cổng chặn nghiệp vụ trên chứng từ chuẩn ERPNext (doc_events).

Mỗi cổng bật/tắt trong ALDA CIM Settings. Thông báo lỗi nói rõ thiếu gì và phải làm gì.
"""

import frappe
from frappe import _

from alda_cim.alda_cim.doctype.alda_cim_settings.alda_cim_settings import get_settings, lines
from alda_cim.utils import has_role, open_ncrs, parse_positions

ISSUE_PURPOSES = ("Material Issue", "Material Transfer for Manufacture", "Manufacture", "Material Consumption for Manufacture")


def _is_integration():
	return frappe.session.user in lines(get_settings().integration_users)


def _row_batches(row):
	if row.get("batch_no"):
		return [row.batch_no]
	if row.get("serial_and_batch_bundle"):
		return [b for b in frappe.get_all("Serial and Batch Entry", filters={"parent": row.serial_and_batch_bundle}, pluck="batch_no") if b]
	return []


# ───────────── Item: tự gắn cờ theo nhóm hàng ─────────────
def item_validate(doc, method=None):
	s = get_settings()
	if doc.is_new() or doc.has_value_changed("item_group"):
		if doc.item_group in lines(s.mtc_item_groups):
			doc.custom_requires_mtc = 1
		if doc.item_group in lines(s.finished_item_groups):
			doc.custom_requires_drawing = 1
	if doc.custom_requires_mtc and not doc.has_batch_no:
		frappe.throw(_("Vật tư bắt buộc MTC phải quản lý theo lô (Batch = Heat No.). Bật 'Has Batch No'."))


# ───────────── Purchase Receipt: vật tư áp lực phải có lô + Heat ─────────────
def purchase_receipt_before_submit(doc, method=None):
	if not get_settings().enforce_mtc:
		return
	for row in doc.items:
		if not frappe.db.get_value("Item", row.item_code, "custom_requires_mtc"):
			continue
		batches = _row_batches(row)
		if not batches:
			frappe.throw(_("Dòng {0} ({1}): vật tư áp lực phải nhập theo lô / Heat No.").format(row.idx, row.item_code))
		for b in batches:
			if not (frappe.db.get_value("Batch", b, "custom_heat_no") or "").strip():
				frappe.throw(_("Dòng {0}: lô {1} chưa ghi Heat No.").format(row.idx, b))


# ───────────── Stock Entry ─────────────
def stock_entry_before_submit(doc, method=None):
	s = get_settings()
	if s.enforce_mtc and doc.purpose in ISSUE_PURPOSES:
		missing = []
		for row in doc.items:
			if not row.s_warehouse or not frappe.db.get_value("Item", row.item_code, "custom_requires_mtc"):
				continue
			batches = _row_batches(row)
			if not batches:
				missing.append(_("dòng {0} {1}: chưa chọn lô/Heat").format(row.idx, row.item_code))
			for b in batches:
				if not frappe.db.exists("Material Test Certificate", {"batch_no": b, "docstatus": 1, "verification_status": "Đã chấp nhận"}):
					heat = frappe.db.get_value("Batch", b, "custom_heat_no")
					missing.append(_("dòng {0} {1} Heat {2}").format(row.idx, row.item_code, heat or b))
		if missing:
			frappe.throw(_("Không được xuất vật tư áp lực chưa có chứng chỉ (MTC) được QC chấp nhận:<br>{0}").format("<br>".join(missing)),
				title=_("Thiếu MTC"))

	if doc.purpose == "Manufacture" and doc.work_order:
		_final_gate(doc.work_order, s)


def _final_gate(work_order, s):
	wo = frappe.db.get_value("Work Order", work_order, ["project", "production_item", "custom_itp"], as_dict=True)
	problems = []
	if s.enforce_final_qc and wo.custom_itp:
		itp = frappe.get_doc("ITP", wo.custom_itp)
		for r in itp.items:
			if r.stage == "Cuối cùng" and r.inspection_template:
				ok = frappe.db.exists("Quality Inspection", {"custom_work_order": work_order, "docstatus": 1,
					"status": "Accepted", "quality_inspection_template": r.inspection_template})
				if not ok:
					problems.append(_("chưa có phiếu kiểm tra cuối '{0}' đạt (ITP TT {1})").format(r.inspection_template, r.seq))
		if s.enforce_itp:
			for r in itp.items:
				if r.point_type.startswith("H") and not _released(itp.name, r.seq, work_order=work_order):
					problems.append(_("điểm Hold TT {0} '{1}' chưa được giải phóng").format(r.seq, r.activity))
	elif s.enforce_final_qc and frappe.db.get_value("Item", wo.production_item, "custom_requires_drawing"):
		problems.append(_("lệnh sản xuất chưa gắn ITP"))
	ncr = open_ncrs(reference_doctype="Work Order", reference_name=work_order)
	if ncr:
		problems.append(_("còn NCR mở: {0}").format(", ".join(ncr)))
	if problems:
		frappe.throw(_("Chưa được nhập kho thành phẩm của lệnh {0}:<br>• {1}").format(work_order, "<br>• ".join(problems)),
			title=_("Cổng kiểm tra cuối"))


def _released(itp, seq, work_order=None, job_card=None):
	f = {"itp": itp, "itp_seq": seq, "docstatus": 1, "result": "Cho phép làm tiếp"}
	if job_card and frappe.db.exists("ITP Release", {**f, "job_card": job_card}):
		return True
	if work_order and frappe.db.exists("ITP Release", {**f, "work_order": work_order}):
		return True
	return False


# ───────────── BOM: phải theo bản vẽ đã duyệt ─────────────
def _check_drawing(drawing, item_code, what):
	if not drawing:
		frappe.throw(_("{0}: sản phẩm {1} bắt buộc gắn bản vẽ kỹ thuật đã duyệt.").format(what, item_code), title=_("Thiếu bản vẽ"))
	d = frappe.db.get_value("Engineering Drawing", drawing, ["docstatus", "status", "item_code", "superseded_by"], as_dict=True)
	if not d or d.docstatus != 1:
		frappe.throw(_("{0}: bản vẽ {1} chưa được duyệt.").format(what, drawing))
	if d.status != "Đang hiệu lực":
		frappe.throw(_("{0}: bản vẽ {1} đã bị thay thế bởi {2} — cập nhật BOM theo phiên bản mới.").format(what, drawing, d.superseded_by or "?"))
	if d.item_code != item_code:
		frappe.throw(_("{0}: bản vẽ {1} là của sản phẩm {2}, không phải {3}.").format(what, drawing, d.item_code, item_code))


def bom_before_submit(doc, method=None):
	if get_settings().enforce_drawing and frappe.db.get_value("Item", doc.item, "custom_requires_drawing"):
		_check_drawing(doc.get("custom_engineering_drawing"), doc.item, _("BOM"))


# ───────────── Work Order ─────────────
def work_order_before_submit(doc, method=None):
	s = get_settings()
	if not frappe.db.get_value("Item", doc.production_item, "custom_requires_drawing"):
		return
	if not doc.project:
		frappe.throw(_("Lệnh sản xuất thành phẩm phải gắn mã đơn (Dự án DA-YYYY-NNNN)."))
	if s.enforce_drawing:
		_check_drawing(frappe.db.get_value("BOM", doc.bom_no, "custom_engineering_drawing"), doc.production_item, _("Lệnh SX"))
	if s.enforce_itp:
		itp = frappe.db.get_value("ITP", {"project": doc.project, "item_code": doc.production_item, "docstatus": 1})
		if not itp:
			frappe.throw(_("Mã đơn {0} chưa có ITP được duyệt cho {1}. Lập ITP trước khi phát lệnh sản xuất.").format(doc.project, doc.production_item),
				title=_("Thiếu ITP"))
		doc.custom_itp = itp


# ───────────── Job Card: điểm Hold + nhật ký hàn ─────────────
def job_card_before_submit(doc, method=None):
	s = get_settings()
	wo = frappe.db.get_value("Work Order", doc.work_order, ["custom_itp", "project"], as_dict=True) if doc.work_order else None
	if s.enforce_welding and frappe.db.get_value("Operation", doc.operation, "custom_is_welding"):
		joints = frappe.get_all("Weld Joint", filters={"docstatus": 1, "job_card": doc.name}, pluck="name") or (
			frappe.get_all("Weld Joint", filters={"docstatus": 1, "work_order": doc.work_order}, pluck="name") if doc.work_order else [])
		if not joints:
			frappe.throw(_("Công đoạn hàn {0}: chưa có mối hàn nào được ghi nhật ký và chốt (WPS, thợ hàn đủ điều kiện, VT/NDE).").format(doc.operation),
				title=_("Thiếu nhật ký hàn"))
		draft = frappe.get_all("Weld Joint", filters={"docstatus": 0, "job_card": doc.name}, pluck="joint_no")
		if draft:
			frappe.throw(_("Còn mối hàn chưa chốt: {0}.").format(", ".join(draft)))
	if s.enforce_itp and wo and wo.custom_itp:
		itp = frappe.get_doc("ITP", wo.custom_itp)
		for r in itp.items:
			if r.operation == doc.operation and r.point_type.startswith("H") and not _released(itp.name, r.seq, doc.work_order, doc.name):
				frappe.throw(_("Công đoạn {0} có điểm HOLD (ITP TT {1}: {2}). QC phải giải phóng (ITP Release) trước khi hoàn thành.").format(
					doc.operation, r.seq, r.activity), title=_("Điểm Hold"))


# ───────────── Delivery Note: đủ hồ sơ + không NCR mở ─────────────
def delivery_note_before_submit(doc, method=None):
	if not get_settings().enforce_dossier:
		return
	projects = {doc.get("project")} | {r.get("project") for r in doc.items}
	projects = {p for p in projects if p}
	needs = any(frappe.db.get_value("Item", r.item_code, "custom_requires_drawing") for r in doc.items)
	if needs and not projects:
		frappe.throw(_("Phiếu giao thành phẩm phải gắn mã đơn."))
	from alda_cim.alda_engineering.doctype.project_dossier.project_dossier import ensure_dossier
	for p in projects:
		ncr = open_ncrs(project=p)
		if ncr:
			frappe.throw(_("Mã đơn {0} còn NCR chưa đóng: {1}.").format(p, ", ".join(ncr)), title=_("Chưa được giao hàng"))
		d = ensure_dossier(p)
		if not d:
			continue
		d.rebuild()
		d.flags.ignore_permissions = True
		d.save()
		if d.status not in ("Đủ hồ sơ", "Đã bàn giao"):
			frappe.throw(_("Hồ sơ chất lượng mã đơn {0} mới đạt {1}%. Còn thiếu:<br>• {2}").format(p, d.completeness, "<br>• ".join(d.missing())),
				title=_("Chưa đủ hồ sơ"))


def delivery_note_on_submit(doc, method=None):
	for p in {doc.get("project")} | {r.get("project") for r in doc.items}:
		if p and frappe.db.exists("Project Dossier", p):
			frappe.db.set_value("Project Dossier", p, "status", "Đã bàn giao")


# ───────────── Duyệt đơn bán / đơn mua ─────────────
def sales_order_before_submit(doc, method=None):
	if not get_settings().enforce_approval or _is_integration():
		return
	if not has_role("Sales Manager", "ALDA Giám đốc"):
		frappe.throw(_("Đơn bán phải do Trưởng kinh doanh (Sales Manager) hoặc Giám đốc xác nhận."), frappe.PermissionError)


def purchase_order_before_submit(doc, method=None):
	s = get_settings()
	if not s.enforce_approval or _is_integration():
		return
	if doc.base_grand_total >= (s.po_director_threshold or 0) and not has_role("ALDA Giám đốc"):
		frappe.throw(_("Đơn mua từ {0} trở lên phải do Giám đốc xác nhận.").format(frappe.format_value(s.po_director_threshold, "Currency")),
			frappe.PermissionError)
	if not has_role("Purchase Manager", "ALDA Giám đốc"):
		frappe.throw(_("Đơn mua phải do Trưởng mua hàng (Purchase Manager) xác nhận."), frappe.PermissionError)
