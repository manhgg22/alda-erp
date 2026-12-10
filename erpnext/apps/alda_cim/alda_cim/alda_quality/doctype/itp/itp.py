# Copyright (c) 2026, ALDA
"""Kế hoạch kiểm tra & thử nghiệm (ITP) theo mã đơn + sản phẩm."""

import frappe
from frappe import _
from frappe.model.document import Document

from alda_cim.utils import four_eyes, require_role


class ITP(Document):
	def validate(self):
		seqs = [r.seq for r in self.items]
		if len(seqs) != len(set(seqs)):
			frappe.throw(_("Số thứ tự (TT) các điểm kiểm tra bị trùng."))
		if not any(r.stage == "Cuối cùng" and r.inspection_template for r in self.items):
			frappe.throw(_("ITP phải có ít nhất một điểm kiểm tra CUỐI CÙNG gắn mẫu kiểm tra (VD: thử áp thuỷ lực)."))
		for r in self.items:
			if r.point_type.startswith(("H", "W")) and r.stage == "Trong quá trình" and not r.operation:
				frappe.throw(_("Điểm {0} ({1}) là Hold/Witness trong quá trình nên phải gắn công đoạn.").format(r.seq, r.activity))

	def before_submit(self):
		require_role("Quality Manager", action=_("duyệt ITP"))
		four_eyes(self, _("Người duyệt ITP"), [self.owner])
		other = frappe.db.exists("ITP", {"project": self.project, "item_code": self.item_code, "docstatus": 1, "name": ["!=", self.name]})
		if other and not self.amended_from:
			frappe.throw(_("Mã đơn {0} / {1} đã có ITP hiệu lực {2}. Huỷ rồi sửa đổi (Amend) ITP đó.").format(self.project, self.item_code, other))
		self.approved_by = frappe.session.user

	def get_row(self, seq):
		for r in self.items:
			if int(r.seq) == int(seq):
				return r
		return None
