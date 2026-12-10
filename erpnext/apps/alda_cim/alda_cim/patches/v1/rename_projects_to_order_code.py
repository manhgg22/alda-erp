"""Đổi tên Project PROJ-#### (do bridge tạo trước đây) thành đúng mã đơn DA-YYYY-NNNN trong project_name.

Bridge tìm Project theo custom_supabase_id nên không bị ảnh hưởng; bảng erp_links bên Supabase
cần cập nhật erp_name tương ứng (xem README của alda_cim).
"""

import frappe

from alda_cim.utils import ORDER_CODE_RE


def execute():
	for p in frappe.get_all("Project", fields=["name", "project_name"]):
		m = ORDER_CODE_RE.match(p.project_name or "")
		if not m or p.name == m.group(1) or frappe.db.exists("Project", m.group(1)):
			continue
		frappe.rename_doc("Project", p.name, m.group(1), force=True)
		print(f"Project {p.name} → {m.group(1)}")
