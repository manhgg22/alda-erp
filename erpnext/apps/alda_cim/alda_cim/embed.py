"""Mở ERPNext từ web ALDA bằng TÀI KHOẢN RIÊNG của từng người (không dùng chung Administrator).

Luồng:
  web ALDA → bridge /erp/ticket (bridge tự xác thực phiên Supabase, lấy email + vai trò web)
           → issue_login(email, web_role)  [chỉ tài khoản tích hợp được gọi]
               · tạo / cập nhật User ERPNext theo email, đồng bộ role theo ROLE_MAP
               · sinh khoá đăng nhập dùng MỘT LẦN, hết hạn sau 60 giây (không có mật khẩu nào đi qua trình duyệt)
           → trình duyệt mở /api/method/alda_cim.embed.login?key=… → đăng nhập đúng người đó → vào desk.

Quyền thật trong ERPNext do role quyết định, nên kỹ sư chỉ làm được việc của kỹ sư, và các cổng chặn
(4 mắt, thử áp, MTC…) áp dụng đúng theo từng người.
"""

import frappe
from frappe import _

from alda_cim.alda_cim.doctype.alda_cim_settings.alda_cim_settings import get_settings, lines
from alda_cim.utils import has_role

KEY_TTL_SEC = 60
EMBED_COOKIE = "alda_embed"
EMBED_SCOPE = "bom"

# Vai trò web ALDA → role ERPNext. Vai trò không có ở đây (Lái xe, Cơ bản, Khách hàng) không mở được ERPNext.
ROLE_MAP = {
	"admin": ["System Manager", "ALDA Giám đốc", "ALDA Trưởng KT", "Quality Manager", "Manufacturing Manager", "Stock Manager",
		"Purchase Manager", "Sales Manager", "Accounts Manager"],
	"engineer": ["ALDA Kỹ thuật", "Manufacturing User", "Stock User"],
	"qc": ["ALDA QC", "Manufacturing User", "Stock User"],
	"production": ["Manufacturing User", "ALDA Hàn", "Stock User"],
	"warehouse": ["Stock User"],
	"purchasing": ["Purchase User", "Stock User"],
	"sales": ["Sales User"],
	"accountant": ["Accounts User", "Stock User", "Purchase User", "Sales User"],
}
MANAGED_ROLES = sorted({r for rs in ROLE_MAP.values() for r in rs})
RESERVED = ("administrator", "guest")


def _caller_allowed():
	return frappe.session.user in lines(get_settings().integration_users) or has_role("System Manager")


def _sync_user(email, full_name, roles):
	if frappe.db.exists("User", email):
		u = frappe.get_doc("User", email)
		if not u.enabled:
			frappe.throw(_("Tài khoản ERPNext {0} đang bị khoá.").format(email), frappe.PermissionError)
	else:
		parts = (full_name or email.split("@")[0]).strip().split(" ", 1)
		u = frappe.get_doc({"doctype": "User", "email": email, "first_name": parts[0], "last_name": parts[1] if len(parts) > 1 else "",
			"user_type": "System User", "send_welcome_email": 0, "language": "vi"})
		u.flags.ignore_permissions = True
		u.insert()
	have = {r.role for r in u.roles}
	add = [r for r in roles if r not in have]
	remove = [r for r in MANAGED_ROLES if r in have and r not in roles]
	if add or remove:
		u.flags.ignore_permissions = True
		if remove:
			u.remove_roles(*remove)
		if add:
			u.add_roles(*add)
	return u.name


@frappe.whitelist()
def issue_login(email, web_role, full_name=None):
	"""Cấp khoá đăng nhập một lần cho người dùng web ALDA. Chỉ bridge (tài khoản tích hợp) được gọi."""
	if not _caller_allowed():
		frappe.throw(_("Chỉ dịch vụ tích hợp được cấp đăng nhập ERPNext."), frappe.PermissionError)
	email = (email or "").strip().lower()
	if not email or "@" not in email or email in RESERVED or email.endswith("@alda.local"):
		frappe.throw(_("Không cấp đăng nhập cho tài khoản {0}.").format(email or "?"), frappe.PermissionError)
	roles = ROLE_MAP.get(web_role or "")
	if not roles:
		frappe.throw(_("Vai trò web '{0}' không được mở ERPNext.").format(web_role), frappe.PermissionError)
	user = _sync_user(email, full_name, roles)
	key = frappe.generate_hash(length=40)
	frappe.cache.set_value(f"alda_embed_login:{key}", user, expires_in_sec=KEY_TTL_SEC)
	frappe.logger("alda_embed", allow_site=True).info({"issued_for": user, "web_role": web_role, "by": frappe.session.user})
	return {"path": f"/api/method/alda_cim.embed.login?key={key}", "user": user, "roles": roles, "expires_in": KEY_TTL_SEC}


@frappe.whitelist(allow_guest=True, methods=["GET"])
def login(key):
	"""Dùng khoá một lần → đăng nhập desk đúng người → chuyển vào /app."""
	cache_key = f"alda_embed_login:{key}"
	user = frappe.cache.get_value(cache_key) if key else None
	if not user:
		frappe.respond_as_web_page(_("Không mở được ERPNext"), _("Liên kết đăng nhập không hợp lệ hoặc đã hết hạn. Mở lại từ web ALDA."),
			http_status_code=403, indicator_color="red")
		return
	frappe.cache.delete_value(cache_key)
	frappe.local.login_manager.login_as(user)
	# Mở từ web ALDA chỉ để làm BOM: desk ẩn thanh bên và chặn điều hướng ra ngoài BOM (public/js/alda_embed.js).
	cm = frappe.local.cookie_manager
	cm.to_delete = [c for c in cm.to_delete if c != EMBED_COOKIE]  # hook clear_embed_flag có thể vừa xếp lệnh xoá
	cm.set_cookie(EMBED_COOKIE, EMBED_SCOPE, httponly=False)
	frappe.local.response["type"] = "redirect"
	frappe.local.response["location"] = "/app/bom"


def clear_embed_flag(login_manager=None):
	"""Hook on_session_creation: mọi lần đăng nhập đều xoá cờ; riêng login() ở trên đặt lại sau đó."""
	cm = getattr(frappe.local, "cookie_manager", None)
	if cm and frappe.request and frappe.request.cookies.get(EMBED_COOKIE):
		cm.delete_cookie(EMBED_COOKIE)
