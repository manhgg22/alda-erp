# Copyright (c) 2026, ALDA
"""Chứng chỉ thợ hàn (WPQ) + duy trì hiệu lực QW-322."""

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import getdate, today

from alda_cim.utils import four_eyes, parse_positions, require_role, wpq_valid_until


class WelderQualification(Document):
	def validate(self):
		if self.t_min > self.t_max:
			frappe.throw(_("Chiều dày min lớn hơn max."))
		if not parse_positions(self.positions_qualified):
			frappe.throw(_("Phải khai báo tư thế đủ điều kiện."))
		self.positions_qualified = ",".join(sorted(parse_positions(self.positions_qualified)))
		if getdate(self.test_date) > getdate(today()):
			frappe.throw(_("Ngày thi không được ở tương lai."))

	def before_submit(self):
		require_role("Quality Manager", "ALDA Trưởng KT", action=_("duyệt chứng chỉ thợ hàn"))
		four_eyes(self, _("Người duyệt WPQ"), [self.owner])
		self.approved_by = frappe.session.user
		self.refresh_validity(save=False)

	def on_cancel(self):
		self.db_set("status", "Hết hiệu lực")

	def refresh_validity(self, save=True):
		valid_until = wpq_valid_until(self.test_date, self.continuity_last_date)
		status = "Còn hiệu lực" if self.result == "Đạt" and getdate(valid_until) >= getdate(today()) else "Hết hiệu lực"
		if save:
			self.db_set({"valid_until": valid_until, "status": status})
		else:
			self.valid_until, self.status = valid_until, status


def expire_all():
	"""Chạy hằng ngày: chuyển WPQ quá hạn sang Hết hiệu lực."""
	for name in frappe.get_all("Welder Qualification", filters={"docstatus": 1, "status": "Còn hiệu lực",
			"valid_until": ["<", today()]}, pluck="name"):
		frappe.db.set_value("Welder Qualification", name, "status", "Hết hiệu lực")
