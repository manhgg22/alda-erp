# Copyright (c) 2026, ALDA
"""Quy trình hàn (WPS) có phiên bản; mỗi số WPS chỉ một phiên bản hiệu lực."""

import frappe
from frappe import _
from frappe.model.document import Document

from alda_cim.utils import four_eyes, parse_positions, require_role


class WPS(Document):
	def validate(self):
		if self.t_min > self.t_max:
			frappe.throw(_("Chiều dày min lớn hơn max."))
		if not parse_positions(self.positions):
			frappe.throw(_("Phải khai báo tư thế hàn cho phép."))
		self.positions = ",".join(sorted(parse_positions(self.positions)))
		pqrs = []
		for r in self.supporting_pqrs:
			p = frappe.db.get_value("PQR", r.pqr, ["docstatus", "welding_process", "base_p_no", "qualified_t_min",
				"qualified_t_max", "pwht"], as_dict=True)
			if not p or p.docstatus != 1:
				frappe.throw(_("PQR {0} chưa được duyệt.").format(r.pqr))
			if p.welding_process not in self.welding_process.split("+") and p.welding_process != self.welding_process:
				frappe.throw(_("PQR {0} dùng quá trình {1}, WPS là {2}.").format(r.pqr, p.welding_process, self.welding_process))
			pqrs.append(p)
		lo = min(p.qualified_t_min for p in pqrs)
		hi = max(p.qualified_t_max for p in pqrs)
		if self.t_min < lo - 1e-9 or self.t_max > hi + 1e-9:
			frappe.throw(_("Phạm vi chiều dày WPS {0}–{1} mm vượt phạm vi PQR hỗ trợ {2}–{3} mm (QW-451).").format(
				self.t_min, self.t_max, lo, hi))
		if self.base_p_no not in {p.base_p_no for p in pqrs}:
			frappe.throw(_("P-No. {0} không được PQR nào hỗ trợ.").format(self.base_p_no))
		if self.pwht not in {p.pwht for p in pqrs}:
			frappe.throw(_("PWHT là biến số thiết yếu: WPS ({0}) không khớp PQR hỗ trợ.").format(self.pwht))

	def before_submit(self):
		require_role("ALDA Trưởng KT", "Quality Manager", action=_("duyệt WPS"))
		four_eyes(self, _("Người duyệt WPS"), [self.owner])
		self.approved_by = frappe.session.user
		self.status = "Đang hiệu lực"

	def on_submit(self):
		for name in frappe.get_all("WPS", filters={"wps_no": self.wps_no, "docstatus": 1, "status": "Đang hiệu lực",
				"name": ["!=", self.name]}, pluck="name"):
			frappe.db.set_value("WPS", name, "status", "Hết hiệu lực")

	def on_cancel(self):
		self.db_set("status", "Hết hiệu lực")
