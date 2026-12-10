# Copyright (c) 2026, ALDA
"""Bộ hồ sơ chất lượng theo mã đơn (Manufacturer's Data Report).

Các hạng mục "tự động" được dựng lại từ dữ liệu ERPNext mỗi lần làm mới; hạng mục "thủ công" giữ
nguyên file và trạng thái người dùng đã nhập. Giao hàng bị chặn khi hồ sơ chưa đủ.
"""

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import now_datetime

from alda_cim.utils import has_role


def _batches_used(project):
	"""Các lô (Heat) đã xuất cho mã đơn qua Stock Entry đã chốt."""
	rows = frappe.db.sql("""
		select distinct sed.item_code, sed.batch_no, sed.serial_and_batch_bundle
		from `tabStock Entry Detail` sed
		join `tabStock Entry` se on se.name = sed.parent
		left join `tabWork Order` wo on wo.name = se.work_order
		where se.docstatus = 1 and ifnull(sed.s_warehouse, '') != ''
		  and (se.project = %(p)s or wo.project = %(p)s or sed.project = %(p)s)
	""", {"p": project}, as_dict=True)
	out = set()
	for r in rows:
		if r.batch_no:
			out.add((r.item_code, r.batch_no))
		elif r.serial_and_batch_bundle:
			for b in frappe.get_all("Serial and Batch Entry", filters={"parent": r.serial_and_batch_bundle}, pluck="batch_no"):
				if b:
					out.add((r.item_code, b))
	return sorted(out)


def _qi(project, prefix):
	return frappe.get_all("Quality Inspection", filters={"custom_project": project, "docstatus": 1,
		"quality_inspection_template": ["like", prefix + "%"]}, fields=["name", "status"])


QI_SOURCES = {"Phiếu NDE": "MOI-HAN", "Phiếu thử áp": "THU-AP", "Phiếu kiểm kích thước": "KICH-THUOC"}


def collect(project, source):
	"""Trả về danh sách (reference_doctype, reference_name, ok, note) cho một nguồn tự động."""
	out = []
	if source == "Bản vẽ đã duyệt":
		for n in frappe.get_all("Engineering Drawing", filters={"project": project, "docstatus": 1, "status": "Đang hiệu lực"}, pluck="name"):
			out.append(("Engineering Drawing", n, True, ""))
	elif source == "ITP":
		for n in frappe.get_all("ITP", filters={"project": project, "docstatus": 1}, pluck="name"):
			out.append(("ITP", n, True, ""))
	elif source == "MTC vật tư":
		for item, batch in _batches_used(project):
			if not frappe.db.get_value("Item", item, "custom_requires_mtc"):
				continue
			mtc = frappe.db.get_value("Material Test Certificate", {"batch_no": batch, "docstatus": 1, "verification_status": "Đã chấp nhận"})
			heat = frappe.db.get_value("Batch", batch, "custom_heat_no")
			out.append(("Material Test Certificate", mtc, bool(mtc), "" if mtc else _("Thiếu MTC cho {0} Heat {1}").format(item, heat)))
	elif source in ("WPS", "WPQ thợ hàn", "Nhật ký mối hàn"):
		joints = frappe.get_all("Weld Joint", filters={"project": project, "docstatus": ["<", 2]}, fields=["name", "wps", "docstatus"])
		if source == "Nhật ký mối hàn":
			for j in joints:
				out.append(("Weld Joint", j.name, j.docstatus == 1, "" if j.docstatus == 1 else _("Mối hàn chưa chốt")))
		elif source == "WPS":
			for w in sorted({j.wps for j in joints if j.docstatus == 1}):
				out.append(("WPS", w, True, ""))
		else:
			names = [j.name for j in joints if j.docstatus == 1]
			wpqs = sorted(set(frappe.get_all("Weld Joint Welder", filters={"parent": ["in", names]}, pluck="wpq"))) if names else []
			for w in wpqs:
				out.append(("Welder Qualification", w, True, ""))
	elif source in QI_SOURCES:
		# Phiếu không đạt đã được kiểm lại đạt thì không tính thiếu (lần không đạt nằm ở NCR).
		qis = _qi(project, QI_SOURCES[source])
		accepted = [q for q in qis if q.status == "Accepted"]
		for q in accepted or qis:
			out.append(("Quality Inspection", q.name, q.status == "Accepted", "" if q.status == "Accepted" else _("Không đạt, chưa kiểm lại")))
	elif source == "Đối chiếu thông số":
		for s in frappe.get_all("Spec Cross Check", filters={"project": project, "docstatus": ["<", 2]},
				fields=["name", "status", "docstatus", "conflict_count"]):
			ok = s.docstatus == 1 and s.status == "Nhất quán"
			note = "" if ok else (_("Còn {0} thông số mâu thuẫn").format(s.conflict_count) if s.conflict_count else _("Chưa duyệt"))
			out.append(("Spec Cross Check", s.name, ok, note))
	elif source == "NCR đã đóng":
		for n in frappe.get_all("Non Conformance", filters={"custom_project": project}, fields=["name", "status"]):
			if n.status == "Cancelled":
				continue
			out.append(("Non Conformance", n.name, n.status == "Resolved", "" if n.status == "Resolved" else _("NCR còn mở")))
	return out


class ProjectDossier(Document):
	def validate(self):
		if not self.items:
			self.rebuild()
		self.compute()

	def rebuild(self):
		tpl = frappe.get_doc("Dossier Template", self.template)
		manual = {(r.category): r for r in (self.items or []) if r.source == "Thủ công"}
		rows = []
		for t in tpl.items:
			if t.source == "Thủ công":
				old = manual.get(t.category)
				rows.append({"category": t.category, "source": t.source, "required": t.required,
					"attachment": old.attachment if old else None,
					"status": old.status if old else "Thiếu", "verified_by": old.verified_by if old else None,
					"note": old.note if old else t.description})
				continue
			found = collect(self.project, t.source)
			if not found:
				rows.append({"category": t.category, "source": t.source, "required": t.required, "status": "Thiếu",
					"note": _("Chưa có chứng từ")})
			for dt, dn, ok, note in found:
				rows.append({"category": t.category, "source": t.source, "required": t.required,
					"reference_doctype": dt, "reference_name": dn,
					"status": "Đã xác nhận" if ok else "Thiếu", "note": note})
		self.set("items", rows)
		self.last_refreshed = now_datetime()

	def compute(self):
		for r in self.items:
			if r.source == "Thủ công":
				if r.status == "Đã xác nhận" and not r.verified_by:
					if not has_role("Quality Manager"):
						frappe.throw(_("Chỉ Quality Manager được xác nhận hồ sơ thủ công ({0}).").format(r.category))
					r.verified_by = frappe.session.user
				if r.status != "Thiếu" and not r.attachment:
					frappe.throw(_("Hạng mục {0}: chưa đính kèm file.").format(r.category))
		req = [r for r in self.items if r.required]
		done = [r for r in req if r.status == "Đã xác nhận"]
		self.completeness = round(100.0 * len(done) / len(req), 1) if req else 100
		if self.status != "Đã bàn giao":
			self.status = "Đủ hồ sơ" if req and len(done) == len(req) else "Đang lập"

	def missing(self):
		return [f"{r.category}" + (f" ({r.note})" if r.note else "") for r in self.items if r.required and r.status != "Đã xác nhận"]


@frappe.whitelist()
def refresh_dossier(name):
	doc = frappe.get_doc("Project Dossier", name)
	doc.check_permission("write")
	doc.rebuild()
	doc.save()
	return {"completeness": doc.completeness, "status": doc.status, "missing": doc.missing()}


def ensure_dossier(project):
	if frappe.db.exists("Project Dossier", project):
		return frappe.get_doc("Project Dossier", project)
	tpl = frappe.db.get_value("Dossier Template", {"is_default": 1}) or frappe.db.get_value("Dossier Template", {})
	if not tpl:
		return None
	doc = frappe.get_doc({"doctype": "Project Dossier", "project": project, "template": tpl})
	doc.insert(ignore_permissions=True)
	return doc
