# Copyright (c) 2026, ALDA
"""Biên bản đánh giá quy trình hàn (PQR) — ASME IX."""

import frappe
from frappe import _
from frappe.model.document import Document

from alda_cim.utils import four_eyes, qw451_range, require_role


class PQR(Document):
	def validate(self):
		self.qualified_t_min, self.qualified_t_max = qw451_range(self.test_thickness_mm)

	def before_submit(self):
		require_role("ALDA Trưởng KT", "Quality Manager", action=_("duyệt PQR"))
		four_eyes(self, _("Người duyệt PQR"), [self.owner])
		types = {t.test_type for t in self.tests}
		if not any(t.startswith("Kéo") for t in types) or not any(t.startswith("Uốn") for t in types):
			frappe.throw(_("PQR phải có kết quả thử kéo và thử uốn (QW-202.1)."))
		if self.impact_tested and not any(t.startswith("Va đập") for t in types):
			frappe.throw(_("Đã đánh dấu có thử va đập nhưng chưa nhập kết quả va đập."))
		bad = [f"{t.test_type} {t.specimen or ''}".strip() for t in self.tests if t.acceptable != "Đạt"]
		if bad:
			frappe.throw(_("PQR có mẫu thử không đạt: {0}.").format(", ".join(bad)))
		self.approved_by = frappe.session.user
