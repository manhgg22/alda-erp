"""Tiện ích dùng chung của alda_cim."""

import re

import frappe
from frappe import _
from frappe.utils import add_months, getdate, today

ORDER_CODE_RE = re.compile(r"^(DA-\d{4}-\d{4})\b")


def has_role(*roles, user=None):
	user = user or frappe.session.user
	if user == "Administrator":
		return True
	return bool(set(roles) & set(frappe.get_roles(user)))


def require_role(*roles, action=""):
	if not has_role(*roles):
		frappe.throw(
			_("Bạn cần một trong các vai trò {0} để {1}.").format(", ".join(roles), action or _("thực hiện thao tác này")),
			frappe.PermissionError,
		)


def four_eyes(doc, approver_field_label, other_users):
	"""Người duyệt không được là người lập/kiểm tra chứng từ (nguyên tắc 4 mắt)."""
	me = frappe.session.user
	if me == "Administrator" or frappe.flags.in_test_bypass_four_eyes:
		return
	if me in [u for u in other_users if u]:
		frappe.throw(_("Nguyên tắc 4 mắt: {0} phải là người khác với người lập / người kiểm tra.").format(approver_field_label))


def parse_positions(s):
	return {p.strip().upper() for p in (s or "").replace(";", ",").split(",") if p.strip()}


def in_range(v, lo, hi):
	v = float(v or 0)
	if lo not in (None, "") and v < float(lo) - 1e-9:
		return False
	if hi not in (None, "") and float(hi or 0) and v > float(hi) + 1e-9:
		return False
	return True


def qw451_range(t):
	"""Phạm vi chiều dày kim loại cơ bản đủ điều kiện theo ASME IX QW-451.1 (mối giáp mép, thử kéo + uốn ngang)."""
	t = float(t or 0)
	if t <= 0:
		return 0, 0
	if t < 1.5:
		return t, 2 * t
	if t <= 10:
		return 1.5, 2 * t
	if t < 38:
		return 5, 2 * t
	if t <= 150:
		return 5, 200
	return 5, round(1.33 * t, 1)


def wpq_valid_until(test_date, continuity_last_date):
	"""QW-322.1: hết hiệu lực nếu không hàn bằng quá trình đó trong 6 tháng."""
	base = max(getdate(test_date), getdate(continuity_last_date)) if continuity_last_date else getdate(test_date)
	return add_months(base, 6)


def project_of(doc):
	"""Lấy mã đơn (Project) của một chứng từ ERPNext."""
	if doc.get("project"):
		return doc.project
	for row in doc.get("items") or []:
		if row.get("project"):
			return row.project
	return None


def open_ncrs(project=None, reference_doctype=None, reference_name=None):
	filters = {"status": "Open"}
	if project:
		filters["custom_project"] = project
	if reference_doctype:
		filters["custom_reference_doctype"] = reference_doctype
		filters["custom_reference_name"] = reference_name
	return frappe.get_all("Non Conformance", filters=filters, pluck="name")


def today_date():
	return getdate(today())
