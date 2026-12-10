"""Mã đơn DA-YYYY-NNNN (Project) và mốc tiến độ T0–T9 (Task) tự cập nhật theo chứng từ."""

import frappe
from frappe import _
from frappe.model.naming import make_autoname
from frappe.utils import nowdate

from alda_cim.utils import ORDER_CODE_RE

MILESTONES = [
	("T0", "Tiếp nhận yêu cầu"),
	("T1", "Báo giá"),
	("T2", "Ký hợp đồng"),
	("T3", "Bản vẽ"),
	("T4", "Khách duyệt bản vẽ"),
	("T5", "BOM"),
	("T6", "Đặt mua vật tư"),
	("T7", "Vật tư về kho"),
	("T8", "Gia công & kiểm tra"),
	("T9", "Thử áp & giao hàng"),
]


# ───────────── Project ─────────────
def project_autoname(doc, method=None):
	m = ORDER_CODE_RE.match((doc.project_name or "").strip())
	if m and not frappe.db.exists("Project", m.group(1)):
		doc.name = m.group(1)
		return
	while True:
		name = make_autoname("DA-.YYYY.-.####", "Project")
		# tránh trùng cả với mã đơn nằm trong project_name (đơn tạo từ web ALDA)
		if not frappe.db.exists("Project", name) and not frappe.db.exists("Project", {"project_name": ["like", name + "%"]}):
			doc.name = name
			return


def project_validate(doc, method=None):
	if not ORDER_CODE_RE.match(doc.project_name or "") and ORDER_CODE_RE.match(doc.name or ""):
		doc.project_name = f"{doc.name} {doc.project_name or ''}".strip()
	if doc.is_new() and not doc.percent_complete_method:
		doc.percent_complete_method = "Task Completion"


def project_after_insert(doc, method=None):
	ensure_tasks(doc.name)
	complete(doc.name, "T0")
	from alda_cim.alda_engineering.doctype.project_dossier.project_dossier import ensure_dossier
	ensure_dossier(doc.name)


def ensure_tasks(project):
	existing = set(frappe.get_all("Task", filters={"project": project}, pluck="subject"))
	for code, title in MILESTONES:
		subject = f"{code} {title}"
		if subject in existing:
			continue
		t = frappe.get_doc({"doctype": "Task", "project": project, "subject": subject, "status": "Open"})
		t.flags.ignore_permissions = True
		t.insert()


def complete(project, *codes):
	if not project or not frappe.db.exists("Project", project):
		return
	for code in codes:
		for name in frappe.get_all("Task", filters={"project": project, "subject": ["like", f"{code} %"],
				"status": ["not in", ["Completed", "Cancelled"]]}, pluck="name"):
			t = frappe.get_doc("Task", name)
			t.status = "Completed"
			t.completed_on = nowdate()
			t.flags.ignore_permissions = True
			t.save()


def _projects(doc):
	ps = {doc.get("project")} | {r.get("project") for r in (doc.get("items") or [])}
	return {p for p in ps if p}


# ───────────── Sự kiện ─────────────
def sales_order_on_submit(doc, method=None):
	if not doc.get("project"):
		p = frappe.get_doc({"doctype": "Project", "project_name": f"{doc.customer_name or doc.customer}",
			"customer": doc.customer, "sales_order": doc.name, "company": doc.company,
			"expected_end_date": doc.delivery_date})
		p.flags.ignore_permissions = True
		p.insert()
		doc.db_set("project", p.name)
		for r in doc.items:
			r.db_set("project", p.name) if r.meta.has_field("project") else None
		frappe.msgprint(_("Đã tạo mã đơn {0}.").format(p.name), alert=True, indicator="green")
	complete(doc.project, "T0", "T1", "T2")


def on_drawing_approved(drawing):
	if drawing.project:
		complete(drawing.project, "T3")
		if drawing.customer_approval in ("Khách đã duyệt", "Không cần"):
			complete(drawing.project, "T4")


def bom_on_submit(doc, method=None):
	complete(doc.get("project"), "T5")


def purchase_order_on_submit(doc, method=None):
	for p in _projects(doc):
		complete(p, "T6")


def purchase_receipt_on_submit(doc, method=None):
	for p in _projects(doc):
		complete(p, "T7")


def stock_entry_on_submit(doc, method=None):
	if doc.purpose == "Manufacture" and doc.work_order:
		complete(frappe.db.get_value("Work Order", doc.work_order, "project"), "T8")


def delivery_note_on_submit(doc, method=None):
	for p in _projects(doc):
		complete(p, "T9")
