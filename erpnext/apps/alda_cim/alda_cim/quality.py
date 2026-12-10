"""NCR (Non Conformance của ERPNext) + liên kết Quality Inspection với mã đơn."""

import frappe
from frappe import _

from alda_cim.utils import has_role

CONCESSION = "Chấp nhận nhân nhượng"


def create_ncr(subject, details=None, project=None, reference_doctype=None, reference_name=None,
		quality_inspection=None, disposition=None):
	"""Mở NCR (idempotent theo chứng từ gốc)."""
	if reference_doctype and reference_name:
		existing = frappe.db.get_value("Non Conformance", {"custom_reference_doctype": reference_doctype,
			"custom_reference_name": reference_name, "status": "Open"})
		if existing:
			return existing
	doc = frappe.get_doc({
		"doctype": "Non Conformance",
		"procedure": frappe.db.get_value("Quality Procedure", {"name": ["like", "QT-ALDA-08%"]}),
		"subject": subject[:140],
		"status": "Open",
		"details": details or subject,
		"custom_project": project,
		"custom_reference_doctype": reference_doctype,
		"custom_reference_name": reference_name,
		"custom_quality_inspection": quality_inspection,
		"custom_disposition": disposition,
	})
	doc.flags.ignore_permissions = True
	doc.insert()
	frappe.msgprint(_("Đã mở phiếu không phù hợp {0}.").format(doc.name), alert=True, indicator="orange")
	return doc.name


def _project_from_reference(rt, rn):
	if not (rt and rn):
		return None, None
	if rt == "Job Card":
		wo = frappe.db.get_value("Job Card", rn, "work_order")
		return frappe.db.get_value("Work Order", wo, "project"), wo
	if rt == "Stock Entry":
		se = frappe.db.get_value("Stock Entry", rn, ["project", "work_order"], as_dict=True) or {}
		p = se.get("project") or (frappe.db.get_value("Work Order", se.get("work_order"), "project") if se.get("work_order") else None)
		return p, se.get("work_order")
	if rt in ("Purchase Receipt", "Delivery Note"):
		return frappe.db.get_value(rt, rn, "project") or frappe.db.get_value(rt + " Item", {"parent": rn, "project": ["is", "set"]}, "project"), None
	return None, None


def qi_before_insert(doc, method=None):
	"""ERPNext đặt mặc định inspected_by = 'user' (không phải User hợp lệ) khi tạo từ API."""
	if not doc.inspected_by or not frappe.db.exists("User", doc.inspected_by):
		doc.inspected_by = frappe.session.user


def qi_validate(doc, method=None):
	qi_before_insert(doc)
	if not doc.get("custom_project") or not doc.get("custom_work_order"):
		p, wo = _project_from_reference(doc.reference_type, doc.reference_name)
		doc.custom_project = doc.get("custom_project") or p
		doc.custom_work_order = doc.get("custom_work_order") or wo
	if doc.get("custom_weld_joint"):
		j = frappe.db.get_value("Weld Joint", doc.custom_weld_joint, ["project", "work_order"], as_dict=True)
		if j:
			doc.custom_project = doc.custom_project or j.project
			doc.custom_work_order = doc.custom_work_order or j.work_order


def qi_before_submit(doc, method=None):
	if (doc.quality_inspection_template or "").startswith("THU-AP"):
		_enforce_hydro(doc)


def _num(reading_rows, *needles):
	"""Lấy giá trị số của hàng kiểm có specification chứa 1 trong các từ khoá (không phân biệt hoa thường)."""
	for r in reading_rows or []:
		spec = (r.specification or "").casefold()
		if any(n in spec for n in needles):
			raw = r.get("reading_1")
			if raw in (None, ""):
				raw = r.get("reading_value")
			try:
				return float(str(raw).replace(",", "."))
			except (TypeError, ValueError):
				return None
	return None


def _enforce_hydro(doc):
	"""Thử áp thuỷ lực (THU-AP): phải ghi áp suất thử thực tế ≥ hệ số × áp suất thiết kế và giữ đủ thời gian.

	Bối cảnh: chú Thắng (máy vê) nghi có bình chỉ thử ~3 kg trong khi áp làm việc 8 kg — thấp hơn mức
	1,25–1,5 lần vẫn thường làm. Cổng này chặn việc chốt phiếu thử áp dưới chuẩn hoặc bỏ trống số liệu.
	"""
	from alda_cim.alda_cim.doctype.alda_cim_settings.alda_cim_settings import get_settings
	s = get_settings()
	if not s.enforce_hydro_pressure:
		return
	readings = doc.get("readings") or []
	actual = _num(readings, "thử thực tế", "thử thuỷ", "thử thủy")
	hold = _num(readings, "giữ áp")
	# Áp suất thiết kế: ưu tiên bản vẽ đang hiệu lực của mã đơn + sản phẩm, rồi tới số ghi trên phiếu.
	design = None
	if doc.get("custom_project") and doc.get("item_code"):
		design = frappe.db.get_value("Engineering Drawing",
			{"project": doc.custom_project, "item_code": doc.item_code, "status": "Đang hiệu lực", "docstatus": 1},
			"design_pressure_bar")
	if not design:
		design = _num(readings, "thiết kế")

	if actual in (None, 0) or actual <= 0:
		frappe.throw(_("Phiếu thử áp phải ghi 'Áp suất thử thực tế' (> 0). Không được bỏ trống số liệu thử áp."))
	factor = s.hydro_min_factor or 1.3
	if design and design > 0:
		required = round(design * factor, 3)
		if actual + 1e-6 < required:
			frappe.throw(_("Áp suất thử {0} bar THẤP hơn mức tối thiểu {1} bar "
				"(= {2} × áp suất thiết kế {3} bar). Không đạt chuẩn thử bền — không được chốt phiếu.").format(
				actual, required, factor, design))
	min_hold = s.hydro_min_hold_min or 0
	if min_hold and (hold is None or hold + 1e-6 < min_hold):
		frappe.throw(_("Thời gian giữ áp {0} phút chưa đạt tối thiểu {1} phút.").format(
			hold if hold is not None else 0, min_hold))


def qi_on_submit(doc, method=None):
	if not doc.inspected_by:
		doc.db_set("inspected_by", frappe.session.user)
	if doc.status == "Rejected":
		create_ncr(
			subject=_("Kiểm tra không đạt: {0} — {1}").format(doc.quality_inspection_template or doc.inspection_type, doc.item_code),
			details=doc.remarks, project=doc.get("custom_project"),
			reference_doctype=doc.reference_type, reference_name=doc.reference_name, quality_inspection=doc.name,
		)
		if doc.get("custom_weld_joint"):
			frappe.db.set_value("Weld Joint", doc.custom_weld_joint, "repair_count",
				(frappe.db.get_value("Weld Joint", doc.custom_weld_joint, "repair_count") or 0) + 1)


def ncr_validate(doc, method=None):
	"""Quy tắc đóng NCR."""
	if doc.is_new():
		return
	before = doc.get_doc_before_save()
	if doc.status == "Resolved" and (not before or before.status != "Resolved"):
		if not doc.get("custom_disposition"):
			frappe.throw(_("Chọn hướng xử lý trước khi đóng NCR."))
		if not (doc.get("custom_root_cause") or "").strip():
			frappe.throw(_("Ghi nguyên nhân gốc trước khi đóng NCR."))
		if not frappe.utils.strip_html(doc.corrective_action or "").strip():
			frappe.throw(_("Ghi hành động khắc phục trước khi đóng NCR."))
		if not has_role("Quality Manager"):
			frappe.throw(_("Chỉ Quality Manager được đóng NCR."), frappe.PermissionError)
		if doc.custom_disposition == CONCESSION:
			if frappe.session.user == doc.owner and frappe.session.user != "Administrator":
				frappe.throw(_("Nhân nhượng phải do người khác người lập NCR phê duyệt."))
			doc.custom_concession_approved_by = frappe.session.user
		doc.custom_closed_by = frappe.session.user
	if doc.status == "Cancelled" and before and before.status != "Cancelled" and not has_role("Quality Manager"):
		frappe.throw(_("Chỉ Quality Manager được huỷ NCR."), frappe.PermissionError)
	if before and before.status == "Resolved" and doc.status == "Open" and not has_role("Quality Manager"):
		frappe.throw(_("Chỉ Quality Manager được mở lại NCR."), frappe.PermissionError)
