# Copyright (c) 2026, ALDA
"""Mối hàn (Weld Map / nhật ký hàn).

Mỗi mối hàn phải:
- dùng WPS đang hiệu lực, chiều dày và tư thế nằm trong phạm vi WPS;
- do thợ hàn có WPQ còn hiệu lực, đúng quá trình, tư thế, chiều dày tại ngày hàn;
- theo bản vẽ / weld map đang hiệu lực;
- khi chốt: VT đạt; nếu yêu cầu NDE thì phải có phiếu NDE đã chốt và đạt.
Chốt mối hàn cập nhật "lần hàn gần nhất" của WPQ (duy trì hiệu lực QW-322).
"""

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import getdate

from alda_cim.utils import in_range, parse_positions, require_role


def find_wpq(welder, process, position, thickness, on_date):
	"""Trả về (wpq_name, lý do lỗi)."""
	rows = frappe.get_all("Welder Qualification", filters={"welder": welder, "docstatus": 1, "result": "Đạt"},
		fields=["name", "welding_process", "positions_qualified", "t_min", "t_max", "valid_until", "welder_stamp"])
	if not rows:
		return None, None, _("chưa có chứng chỉ WPQ nào được duyệt")
	reasons = []
	for w in rows:
		if w.welding_process != process and w.welding_process not in process.split("+"):
			reasons.append(_("{0}: khác quá trình ({1})").format(w.name, w.welding_process)); continue
		if position.upper() not in parse_positions(w.positions_qualified):
			reasons.append(_("{0}: không đủ điều kiện tư thế {1}").format(w.name, position)); continue
		if not in_range(thickness, w.t_min, w.t_max):
			reasons.append(_("{0}: chiều dày {1} ngoài {2}–{3} mm").format(w.name, thickness, w.t_min, w.t_max)); continue
		if not w.valid_until or getdate(w.valid_until) < getdate(on_date):
			reasons.append(_("{0}: hết hiệu lực từ {1}").format(w.name, w.valid_until)); continue
		return w.name, w.welder_stamp, None
	return None, None, "; ".join(reasons)


class WeldJoint(Document):
	def validate(self):
		wps = frappe.db.get_value("WPS", self.wps, ["docstatus", "status", "welding_process", "t_min", "t_max", "positions"], as_dict=True)
		if not wps or wps.docstatus != 1 or wps.status != "Đang hiệu lực":
			frappe.throw(_("WPS {0} không còn hiệu lực hoặc chưa được duyệt.").format(self.wps))
		if not in_range(self.thickness_mm, wps.t_min, wps.t_max):
			frappe.throw(_("Chiều dày {0} mm nằm ngoài phạm vi WPS {1} ({2}–{3} mm).").format(self.thickness_mm, self.wps, wps.t_min, wps.t_max))
		self.position = (self.position or "").strip().upper()
		if self.position not in parse_positions(wps.positions):
			frappe.throw(_("Tư thế {0} không có trong WPS {1} ({2}).").format(self.position, self.wps, wps.positions))
		dr = frappe.db.get_value("Engineering Drawing", self.drawing, ["docstatus", "status", "project"], as_dict=True)
		if not dr or dr.docstatus != 1 or dr.status != "Đang hiệu lực":
			frappe.throw(_("Bản vẽ {0} chưa duyệt hoặc đã bị thay thế.").format(self.drawing))
		if dr.project and dr.project != self.project:
			frappe.throw(_("Bản vẽ {0} thuộc mã đơn {1}.").format(self.drawing, dr.project))
		if self.work_order:
			p = frappe.db.get_value("Work Order", self.work_order, "project")
			if p != self.project:
				frappe.throw(_("Lệnh SX {0} thuộc mã đơn {1}.").format(self.work_order, p))
		if self.job_card and not self.work_order:
			self.work_order = frappe.db.get_value("Job Card", self.job_card, "work_order")
		seen = set()
		for r in self.welders:
			if r.welder in seen:
				frappe.throw(_("Thợ hàn {0} bị lặp.").format(r.welder))
			seen.add(r.welder)
			wpq, stamp, why = find_wpq(r.welder, wps.welding_process, self.position, self.thickness_mm, self.weld_date)
			if not wpq:
				frappe.throw(_("Thợ hàn {0} ({1}) KHÔNG đủ điều kiện hàn mối {2}: {3}.").format(
					r.welder, r.welder_name or "", self.joint_no, why))
			r.wpq, r.stamp = wpq, stamp

	def before_submit(self):
		require_role("ALDA QC", "Quality Manager", "ALDA Hàn", action=_("chốt mối hàn"))
		if self.visual_result != "Đạt":
			frappe.throw(_("Mối hàn {0}: kiểm tra bằng mắt (VT) chưa đạt.").format(self.joint_no))
		if self.nde_method != "Không":
			if not self.nde_inspection:
				frappe.throw(_("Mối hàn {0} yêu cầu NDE {1}: chưa có phiếu NDE.").format(self.joint_no, self.nde_method))
			qi = frappe.db.get_value("Quality Inspection", self.nde_inspection, ["docstatus", "status"], as_dict=True)
			if not qi or qi.docstatus != 1 or qi.status != "Accepted":
				frappe.throw(_("Phiếu NDE {0} chưa chốt hoặc không đạt.").format(self.nde_inspection))

	def on_submit(self):
		for r in self.welders:
			w = frappe.get_doc("Welder Qualification", r.wpq)
			if not w.continuity_last_date or getdate(w.continuity_last_date) < getdate(self.weld_date):
				w.db_set("continuity_last_date", self.weld_date)
				w.refresh_validity()
