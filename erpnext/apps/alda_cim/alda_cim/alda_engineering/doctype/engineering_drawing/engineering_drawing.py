# Copyright (c) 2026, ALDA
"""Bản vẽ kỹ thuật có phiên bản (Rev) và phê duyệt 3 bước.

Người lập → Người kiểm tra (khác người lập) → Người duyệt (khác cả hai), và khách đã duyệt nếu cần.
Duyệt bản Rev mới thì bản Rev cũ tự chuyển "Đã thay thế". BOM / Lệnh SX theo bản cũ bị chặn.
"""

import frappe
from frappe import _
from frappe.model.document import Document

from alda_cim.utils import four_eyes, require_role


class EngineeringDrawing(Document):
	def validate(self):
		prev = frappe.get_all("Engineering Drawing", filters={"drawing_no": self.drawing_no, "docstatus": 1,
			"name": ["!=", self.name]}, pluck="name")
		if prev and not (self.change_note or "").strip():
			frappe.throw(_("Bản vẽ {0} đã có phiên bản trước ({1}) — phải ghi nội dung thay đổi.").format(self.drawing_no, ", ".join(prev)))
		if self.get("workflow_state") == "Chờ duyệt" and not self.checked_by:
			require_role("ALDA Kỹ thuật", "ALDA Trưởng KT", action=_("kiểm tra bản vẽ"))
			four_eyes(self, _("Người kiểm tra bản vẽ"), [self.owner])
			self.checked_by = frappe.session.user
		if self.customer_approval == "Khách đã duyệt" and not (self.customer_approval_ref or self.customer_approval_file):
			frappe.throw(_("Ghi căn cứ khách duyệt (số email / biên bản) hoặc đính kèm file."))

	def before_submit(self):
		require_role("ALDA Trưởng KT", action=_("duyệt bản vẽ"))
		if not self.checked_by:
			frappe.throw(_("Bản vẽ chưa qua bước kiểm tra."))
		four_eyes(self, _("Người duyệt bản vẽ"), [self.owner, self.checked_by])
		if self.customer_approval not in ("Không cần", "Khách đã duyệt"):
			frappe.throw(_("Bản vẽ chưa được khách duyệt ({0}).").format(self.customer_approval))
		self.approved_by = frappe.session.user
		self.status = "Đang hiệu lực"

	def on_submit(self):
		for name in frappe.get_all("Engineering Drawing", filters={"drawing_no": self.drawing_no, "docstatus": 1,
				"status": "Đang hiệu lực", "name": ["!=", self.name]}, pluck="name"):
			frappe.db.set_value("Engineering Drawing", name, {"status": "Đã thay thế", "superseded_by": self.name})
		from alda_cim.milestones import on_drawing_approved
		on_drawing_approved(self)

	def on_cancel(self):
		self.db_set("status", "Đã thay thế")
