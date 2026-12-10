# Copyright (c) 2026, ALDA
"""Chứng chỉ vật liệu (MTC) gắn với Heat No. (= Batch trong ERPNext).

Quy tắc:
- Lô phải đúng vật tư, phải có Heat No.
- Kết quả từng chỉ tiêu tự tính từ min/max.
- Chỉ QC (ALDA QC / Quality Manager) được chốt; người chốt khác người lập (4 mắt).
- "Đã chấp nhận" chỉ khi mọi chỉ tiêu đạt, có đủ hoá + cơ tính. Mỗi lô chỉ có 1 MTC được chấp nhận.
- "Từ chối" tự mở NCR gửi nhà cung cấp.
"""

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import now_datetime

from alda_cim.utils import four_eyes, require_role

ACCEPTED = "Đã chấp nhận"
REJECTED = "Từ chối"


def _judge(row):
	lo, hi, v = row.min_value, row.max_value, row.value
	ok = True
	if lo not in (None, "") and lo != 0 and v < lo:
		ok = False
	if hi not in (None, "") and hi != 0 and v > hi:
		ok = False
	row.result = "Đạt" if ok else "Không đạt"
	return ok


class MaterialTestCertificate(Document):
	def validate(self):
		batch = frappe.db.get_value("Batch", self.batch_no, ["item", "custom_heat_no"], as_dict=True)
		if not batch:
			frappe.throw(_("Không tìm thấy lô {0}").format(self.batch_no))
		if batch.item != self.item_code:
			frappe.throw(_("Lô {0} thuộc vật tư {1}, không phải {2}.").format(self.batch_no, batch.item, self.item_code))
		if not (batch.custom_heat_no or "").strip():
			frappe.throw(_("Lô {0} chưa có Heat No. — không thể gắn chứng chỉ.").format(self.batch_no))
		for row in (self.chemical or []) + (self.mechanical or []):
			_judge(row)

	def before_submit(self):
		require_role("ALDA QC", "Quality Manager", action=_("chốt chứng chỉ vật liệu"))
		four_eyes(self, _("Người kiểm tra MTC"), [self.owner])
		if self.verification_status not in (ACCEPTED, REJECTED):
			frappe.throw(_("Phải chọn kết quả kiểm tra: Đã chấp nhận hoặc Từ chối."))
		if self.verification_status == ACCEPTED:
			if not self.chemical or not self.mechanical:
				frappe.throw(_("MTC phải có đủ thành phần hoá học và cơ tính mới được chấp nhận."))
			fails = [r.element for r in self.chemical if r.result != "Đạt"] + [r.property for r in self.mechanical if r.result != "Đạt"]
			if fails:
				frappe.throw(_("Không thể chấp nhận: chỉ tiêu không đạt {0}.").format(", ".join(fails)))
			dup = frappe.db.exists("Material Test Certificate", {"batch_no": self.batch_no, "docstatus": 1,
				"verification_status": ACCEPTED, "name": ["!=", self.name]})
			if dup:
				frappe.throw(_("Lô {0} đã có MTC được chấp nhận: {1}.").format(self.batch_no, dup))
		elif not (self.remarks or "").strip():
			frappe.throw(_("Từ chối MTC phải ghi rõ lý do ở mục Ghi chú."))
		self.verified_by = frappe.session.user
		self.verified_on = now_datetime()

	def on_submit(self):
		if self.verification_status == REJECTED:
			from alda_cim.quality import create_ncr
			create_ncr(
				subject=_("MTC bị từ chối: {0} — Heat {1}").format(self.item_code, self.heat_no),
				details=self.remarks, reference_doctype=self.doctype, reference_name=self.name,
				disposition="Trả nhà cung cấp",
			)
