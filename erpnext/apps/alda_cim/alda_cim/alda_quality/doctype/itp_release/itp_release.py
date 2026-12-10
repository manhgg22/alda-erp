# Copyright (c) 2026, ALDA
"""Giải phóng điểm Hold / xác nhận điểm Witness của ITP."""

import frappe
from frappe import _
from frappe.model.document import Document

from alda_cim.utils import require_role


class ITPRelease(Document):
	def validate(self):
		itp = frappe.get_doc("ITP", self.itp)
		if itp.docstatus != 1:
			frappe.throw(_("ITP {0} chưa được duyệt.").format(self.itp))
		row = itp.get_row(self.itp_seq)
		if not row:
			frappe.throw(_("ITP {0} không có điểm kiểm tra TT {1}.").format(self.itp, self.itp_seq))
		self.activity = row.activity
		self.point_type = row.point_type
		if self.work_order:
			wo_project = frappe.db.get_value("Work Order", self.work_order, "project")
			if wo_project != itp.project:
				frappe.throw(_("Lệnh SX {0} thuộc mã đơn {1}, không phải {2}.").format(self.work_order, wo_project, itp.project))
		if self.job_card and not self.work_order:
			self.work_order = frappe.db.get_value("Job Card", self.job_card, "work_order")
		if row.inspection_template and self.result == "Cho phép làm tiếp":
			if not self.quality_inspection:
				frappe.throw(_("Điểm {0} yêu cầu phiếu kiểm tra theo mẫu {1}.").format(row.seq, row.inspection_template))
			qi = frappe.db.get_value("Quality Inspection", self.quality_inspection,
				["docstatus", "status", "quality_inspection_template"], as_dict=True)
			if not qi or qi.docstatus != 1 or qi.status != "Accepted":
				frappe.throw(_("Phiếu kiểm tra {0} chưa chốt hoặc không đạt.").format(self.quality_inspection))
			if qi.quality_inspection_template != row.inspection_template:
				frappe.throw(_("Phiếu kiểm tra dùng mẫu {0}, ITP yêu cầu {1}.").format(qi.quality_inspection_template, row.inspection_template))
		self._row = row

	def before_submit(self):
		require_role("ALDA QC", "Quality Manager", action=_("giải phóng điểm kiểm tra ITP"))
		row = getattr(self, "_row", None) or frappe.get_doc("ITP", self.itp).get_row(self.itp_seq)
		if row.responsible in ("Khách hàng", "TPI / Đăng kiểm") and row.point_type.startswith(("H", "W")) and not self.witness_name:
			frappe.throw(_("Điểm {0} cần {1} chứng kiến — ghi tên người chứng kiến.").format(row.seq, row.responsible))
		self.released_by = frappe.session.user

	def on_submit(self):
		if self.result == "Không đạt":
			from alda_cim.quality import create_ncr
			create_ncr(subject=_("Điểm ITP {0} không đạt: {1}").format(self.itp_seq, self.activity),
				details=self.remarks, project=self.project, reference_doctype=self.doctype, reference_name=self.name)
