# Cấu hình ERPNext 16 cho ALDA (chạy BÊN TRONG container backend, do setup-erpnext.ts gọi).
# Idempotent: chạy lại nhiều lần không sao.
#   - hoàn tất Setup Wizard (công ty DEMO, tiền VND, múi giờ Asia/Ho_Chi_Minh, tiếng Việt)
#   - Stock Settings: cấm âm kho, Moving Average, tự chọn Heat/Lô FIFO khi xuất
#   - Custom Field: custom_supabase_id / custom_supabase_line_id / Batch.custom_heat_no
#   - nhóm vật tư, kho cha, năm tài chính
#   - user alda-bridge + API key (in ra JSON dòng cuối)
import json
import os
import sys

import frappe

SITE = os.environ.get("ERP_SITE", "frontend")
COMPANY = os.environ.get("ERP_COMPANY_NAME", "ALDA Demo")
ABBR = os.environ.get("ERP_COMPANY_ABBR", "ALDA")
BRIDGE_USER = "alda-bridge@alda.local"
ADMIN_PASSWORD = os.environ.get("ERP_ADMIN_PASSWORD") or ""

frappe.init(site=SITE, sites_path=".")
frappe.connect()
frappe.set_user("Administrator")
out = {}


def step(msg):
    print("•", msg, flush=True)


# ---------- Setup Wizard ----------
if not frappe.db.get_single_value("System Settings", "setup_complete"):
    from frappe.desk.page.setup_wizard.setup_wizard import setup_complete

    step("Chạy Setup Wizard (công ty %s)…" % COMPANY)
    res = setup_complete({
        "language": "Tiếng Việt" if frappe.db.exists("Language", "vi") else "English",
        "country": "Vietnam",
        "timezone": "Asia/Ho_Chi_Minh",
        "currency": "VND",
        "full_name": "Quản trị ALDA",
        "email": "admin@alda.local",
        "password": ADMIN_PASSWORD or frappe.generate_hash(length=16),
        "company_name": COMPANY,
        "company_abbr": ABBR,
        "chart_of_accounts": "Standard",
        "fy_start_date": "2026-01-01",
        "fy_end_date": "2026-12-31",
        "setup_demo": 0,
    })
    frappe.db.commit()
    step("Setup Wizard: %s" % res)
else:
    step("Setup Wizard đã hoàn tất từ trước")

company = frappe.db.get_value("Company", {"company_name": COMPANY}, "name") or frappe.get_all("Company", pluck="name")[0]
abbr = frappe.db.get_value("Company", company, "abbr")
out["company"] = company

# Tiếng Việt + múi giờ cho toàn hệ thống
ss = frappe.get_single("System Settings")
if frappe.db.exists("Language", "vi"):
    ss.language = "vi"
ss.time_zone = "Asia/Ho_Chi_Minh"
ss.flags.ignore_mandatory = True
ss.save()

if ADMIN_PASSWORD:
    from frappe.utils.password import update_password
    update_password("Administrator", ADMIN_PASSWORD)

# Năm tài chính 2026 + 2027 (để phiếu đầu năm sau vẫn ghi sổ được)
for y in (2026, 2027):
    if not frappe.db.exists("Fiscal Year", str(y)):
        fy = frappe.get_doc({"doctype": "Fiscal Year", "year": str(y), "year_start_date": f"{y}-01-01", "year_end_date": f"{y}-12-31"})
        fy.append("companies", {"company": company})
        fy.insert(ignore_permissions=True)
        step(f"Tạo năm tài chính {y}")

# ---------- Stock Settings ----------
st = frappe.get_single("Stock Settings")
st.allow_negative_stock = 0
st.valuation_method = "Moving Average"
for f, v in {
    "enable_serial_and_batch_no_for_item": 1,  # v16: công tắc chung cho phép Item theo lô/serial
    "auto_create_serial_and_batch_bundle_for_outward": 1,
    "pick_serial_and_batch_based_on": "FIFO",
    "use_serial_batch_fields": 1,
    "stock_uom_label": None,
}.items():
    if v is not None and st.meta.has_field(f):
        st.set(f, v)
st.flags.ignore_mandatory = True
st.save()
step("Stock Settings: cấm âm kho, Moving Average, tự chọn Heat/Lô FIFO khi xuất")

# ---------- Custom Fields ----------
from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

sid = lambda after: {"fieldname": "custom_supabase_id", "label": "Supabase ID (ALDA repo)", "fieldtype": "Data",
                     "read_only": 1, "no_copy": 1, "search_index": 1, "insert_after": after}
lid = {"fieldname": "custom_supabase_line_id", "label": "Supabase line ID", "fieldtype": "Data", "read_only": 1, "no_copy": 1, "insert_after": "item_code"}
create_custom_fields({
    "Item": [sid("item_group")], "Item Group": [sid("parent_item_group")], "Warehouse": [sid("parent_warehouse")],
    "Supplier": [sid("supplier_group")], "Customer": [sid("customer_group")], "Project": [sid("project_name")],
    "Stock Entry": [sid("stock_entry_type")], "Purchase Receipt": [sid("supplier")], "BOM": [sid("item")],
    "Purchase Order": [sid("supplier")], "Work Order": [sid("production_item")],
    "Quality Inspection": [sid("inspection_type")], "Quotation": [sid("party_name")], "Sales Order": [sid("customer")],
    "Delivery Note": [sid("customer")], "Sales Invoice": [sid("customer")], "Purchase Invoice": [sid("supplier")],
    "Payment Entry": [sid("party")],
    "Stock Entry Detail": [lid], "Purchase Receipt Item": [lid], "Purchase Order Item": [lid],
    "Sales Order Item": [lid], "Delivery Note Item": [lid], "Sales Invoice Item": [lid], "Quotation Item": [lid],
    "Batch": [{"fieldname": "custom_heat_no", "label": "Heat No.", "fieldtype": "Data", "in_list_view": 1, "in_standard_filter": 1, "insert_after": "batch_id"}],
}, update=True)
step("Custom Field: custom_supabase_id, custom_supabase_line_id, Batch.custom_heat_no")

# ---------- Manufacturing Settings ----------
ms = frappe.get_single("Manufacturing Settings")
ms.backflush_raw_materials_based_on = "Material Transferred for Manufacture"   # trừ đúng Heat đã cấp ra xưởng
ms.enable_operations_and_job_cards = 1   # công đoạn + Job Card (bắt buộc cho báo công đoạn)
ms.allow_overtime = 1                     # xưởng làm ngoài giờ hành chính vẫn báo được
ms.default_wip_warehouse = None
if hasattr(ms, "job_card_excess_transfer"):
    ms.job_card_excess_transfer = 0
ms.save()
step("Manufacturing Settings: trừ vật tư theo phần đã cấp cho lệnh (giữ Heat No.)")

# ---------- Nhóm vật tư & kho cha ----------
for name in ("Vật tư ALDA", "Thành phẩm ALDA"):
    if not frappe.db.exists("Item Group", name):
        frappe.get_doc({"doctype": "Item Group", "item_group_name": name, "parent_item_group": "All Item Groups", "is_group": 1}).insert(ignore_permissions=True)
wh_parent = f"Kho ALDA - {abbr}"
if not frappe.db.exists("Warehouse", wh_parent):
    root = frappe.db.get_value("Warehouse", {"company": company, "is_group": 1, "parent_warehouse": ["in", ["", None]]}, "name")
    frappe.get_doc({"doctype": "Warehouse", "warehouse_name": "Kho ALDA", "company": company, "is_group": 1, "parent_warehouse": root}).insert(ignore_permissions=True)
step(f"Nhóm 'Vật tư ALDA', 'Thành phẩm ALDA'; kho cha '{wh_parent}'")

# ---------- Mẫu thuế GTGT theo dòng (VAT 0/5/8/10%) ----------
vat = frappe.db.get_value("Account", {"company": company, "account_type": "Tax", "is_group": 0, "account_name": ["like", "VAT%"]}, "name")     or frappe.db.get_value("Account", {"company": company, "account_type": "Tax", "is_group": 0}, "name")
for rate in (0, 5, 8, 10):
    title = f"VAT {rate}%"
    if vat and not frappe.db.exists("Item Tax Template", {"title": title, "company": company}):
        frappe.get_doc({"doctype": "Item Tax Template", "title": title, "company": company,
                        "taxes": [{"tax_type": vat, "tax_rate": rate}]}).insert(ignore_permissions=True)
step(f"Mẫu thuế dòng VAT 0/5/8/10% (tài khoản {vat})")

# ---------- finance ----------
# Tài khoản tiền cho thu/chi: tiền mặt mặc định + một tài khoản tiền gửi (mẫu); gắn vào hình thức "Cash" / "Bank Transfer"
cash_acc = frappe.db.get_value("Company", company, "default_cash_account")     or frappe.db.get_value("Account", {"company": company, "account_type": "Cash", "is_group": 0}, "name")
bank_acc = frappe.db.get_value("Account", {"company": company, "account_type": "Bank", "is_group": 0}, "name")
if not bank_acc:
    parent = frappe.db.get_value("Account", {"company": company, "account_type": "Bank", "is_group": 1}, "name")
    if parent:
        bank_acc = frappe.get_doc({"doctype": "Account", "account_name": "Tiền gửi ngân hàng (mẫu)", "parent_account": parent,
                                   "company": company, "account_type": "Bank", "is_group": 0}).insert(ignore_permissions=True).name
if bank_acc and not frappe.db.get_value("Company", company, "default_bank_account"):
    frappe.db.set_value("Company", company, "default_bank_account", bank_acc)
for mode, kind, acc in (("Cash", "Cash", cash_acc), ("Bank Transfer", "Bank", bank_acc)):
    if not acc:
        continue
    if not frappe.db.exists("Mode of Payment", mode):
        frappe.get_doc({"doctype": "Mode of Payment", "mode_of_payment": mode, "type": kind}).insert(ignore_permissions=True)
    mop = frappe.get_doc("Mode of Payment", mode)
    if not any(a.company == company for a in mop.accounts):
        mop.append("accounts", {"company": company, "default_account": acc})
        mop.save(ignore_permissions=True)
step(f"Hình thức thu/chi: Cash → {cash_acc}; Bank Transfer → {bank_acc}")

# ---------- User alda-bridge + API key ----------
roles = ["Stock Manager", "Stock User", "Item Manager", "Purchase Manager", "Purchase User", "Purchase Master Manager", "Sales Manager", "Sales User", "Sales Master Manager",
         "Manufacturing Manager", "Manufacturing User", "Projects Manager", "Projects User", "Accounts User"]
if not frappe.db.exists("User", BRIDGE_USER):
    u = frappe.get_doc({"doctype": "User", "email": BRIDGE_USER, "first_name": "ALDA Bridge", "user_type": "System User", "send_welcome_email": 0})
    u.insert(ignore_permissions=True)
u = frappe.get_doc("User", BRIDGE_USER)
u.add_roles(*[r for r in roles if frappe.db.exists("Role", r)])
regen = "--regen-key" in sys.argv or not u.api_key
if regen:
    u.api_key = frappe.generate_hash(length=15)
    secret = frappe.generate_hash(length=15)
    u.api_secret = secret
    u.save(ignore_permissions=True)
    out["api_key"], out["api_secret"] = u.api_key, secret
    step("Sinh API key cho alda-bridge")
else:
    step("alda-bridge đã có API key (thêm --regen-key để sinh lại)")

# Scheduler: cần cho Repost Item Valuation (tính lại giá vốn khi sửa/huỷ chứng từ ngược ngày), email, báo cáo định kỳ
from frappe.utils.scheduler import enable_scheduler, is_scheduler_disabled
if is_scheduler_disabled():
    enable_scheduler()
    step("Bật scheduler")

frappe.db.commit()
print("JSON:" + json.dumps(out), flush=True)
