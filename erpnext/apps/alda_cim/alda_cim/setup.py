"""Cài đặt idempotent: vai trò, custom field, workflow, mẫu hồ sơ, agent, workspace.

Chạy tự động ở before_migrate (vai trò) và after_migrate/after_install (phần còn lại).
Chạy tay: bench --site frontend execute alda_cim.setup.after_migrate
"""

import json

import frappe
from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

ROLES = {
	"ALDA Giám đốc": "Ban giám đốc: duyệt đơn lớn, xem toàn bộ",
	"ALDA Kỹ thuật": "Kỹ sư thiết kế: lập / kiểm tra bản vẽ, BOM",
	"ALDA Trưởng KT": "Trưởng phòng kỹ thuật: duyệt bản vẽ, WPS, PQR",
	"ALDA QC": "Nhân viên QC: kiểm tra, NDE, giải phóng điểm Hold",
	"ALDA Hàn": "Điều phối hàn: WPS, WPQ, nhật ký mối hàn",
	"ALDA Agent": "Tài khoản AI agent: chỉ đọc + tạo đề xuất, KHÔNG được chốt chứng từ",
}


def before_migrate():
	ensure_roles()


def after_install():
	after_migrate()


def after_migrate():
	ensure_roles()
	ensure_custom_fields()
	ensure_permissions()
	ensure_settings()
	ensure_workflows()
	ensure_dossier_template()
	ensure_quality_procedure()
	ensure_agents()
	flag_existing_masters()
	backfill_projects()
	ensure_workspace()
	frappe.db.commit()


def ensure_roles():
	for name, desc in ROLES.items():
		if not frappe.db.exists("Role", name):
			frappe.get_doc({"doctype": "Role", "role_name": name, "desk_access": 1, "description": desc}).insert(ignore_permissions=True)


def ensure_custom_fields():
	create_custom_fields({
		"Item": [
			{"fieldname": "custom_requires_mtc", "fieldtype": "Check", "label": "Bắt buộc MTC (vật tư áp lực)",
				"insert_after": "has_batch_no", "description": "Xuất kho phải có chứng chỉ vật liệu được QC chấp nhận"},
			{"fieldname": "custom_requires_drawing", "fieldtype": "Check", "label": "Bắt buộc bản vẽ / ITP / hồ sơ",
				"insert_after": "custom_requires_mtc", "description": "Thành phẩm: BOM, lệnh SX, giao hàng phải qua các cổng kỹ thuật và QC"},
		],
		"BOM": [
			{"fieldname": "custom_engineering_drawing", "fieldtype": "Link", "options": "Engineering Drawing",
				"label": "Bản vẽ kỹ thuật", "insert_after": "item", "allow_on_submit": 0},
		],
		"Work Order": [
			{"fieldname": "custom_itp", "fieldtype": "Link", "options": "ITP", "label": "ITP", "read_only": 1,
				"insert_after": "project", "no_copy": 1},
		],
		"Operation": [
			{"fieldname": "custom_is_welding", "fieldtype": "Check", "label": "Là công đoạn hàn",
				"insert_after": "workstation", "description": "Hoàn thành công đoạn phải có nhật ký mối hàn đã chốt"},
		],
		"Quality Inspection": [
			{"fieldname": "custom_project", "fieldtype": "Link", "options": "Project", "label": "Mã đơn",
				"insert_after": "reference_name", "in_standard_filter": 1},
			{"fieldname": "custom_work_order", "fieldtype": "Link", "options": "Work Order", "label": "Lệnh sản xuất",
				"insert_after": "custom_project", "in_standard_filter": 1},
			{"fieldname": "custom_weld_joint", "fieldtype": "Link", "options": "Weld Joint", "label": "Mối hàn",
				"insert_after": "custom_work_order"},
		],
		"Non Conformance": [
			{"fieldname": "custom_project", "fieldtype": "Link", "options": "Project", "label": "Mã đơn",
				"insert_after": "subject", "in_standard_filter": 1, "in_list_view": 1},
			{"fieldname": "custom_reference_doctype", "fieldtype": "Link", "options": "DocType", "label": "Chứng từ gốc",
				"insert_after": "custom_project"},
			{"fieldname": "custom_reference_name", "fieldtype": "Dynamic Link", "options": "custom_reference_doctype",
				"label": "Số chứng từ gốc", "insert_after": "custom_reference_doctype"},
			{"fieldname": "custom_quality_inspection", "fieldtype": "Link", "options": "Quality Inspection",
				"label": "Phiếu kiểm tra", "insert_after": "custom_reference_name"},
			{"fieldname": "custom_disposition", "fieldtype": "Select", "label": "Hướng xử lý",
				"options": "\nSửa lại\nLoại bỏ\nChấp nhận nhân nhượng\nTrả nhà cung cấp", "insert_after": "status"},
			{"fieldname": "custom_root_cause", "fieldtype": "Small Text", "label": "Nguyên nhân gốc", "insert_after": "details"},
			{"fieldname": "custom_cost", "fieldtype": "Currency", "label": "Chi phí phát sinh", "insert_after": "custom_disposition"},
			{"fieldname": "custom_concession_approved_by", "fieldtype": "Link", "options": "User",
				"label": "Người duyệt nhân nhượng", "read_only": 1, "insert_after": "custom_cost"},
			{"fieldname": "custom_closed_by", "fieldtype": "Link", "options": "User", "label": "Người đóng NCR",
				"read_only": 1, "insert_after": "custom_concession_approved_by"},
		],
	}, update=True)


# Quyền của các role ALDA trên DocType chuẩn ERPNext: (doctype, role, "rwcsxd")
STD_PERMS = [
	("Quality Inspection", "ALDA QC", "rwcs"), ("Quality Inspection", "Quality Manager", "rwcsx"),
	("Quality Inspection Template", "ALDA QC", "r"), ("Non Conformance", "ALDA QC", "rwc"),
	("Non Conformance", "Quality Manager", "rwcd"), ("Non Conformance", "ALDA Giám đốc", "r"),
	("Employee", "ALDA Hàn", "r"), ("Employee", "ALDA QC", "r"), ("Employee", "Quality Manager", "r"),
	("BOM", "ALDA Kỹ thuật", "rwc"), ("BOM", "ALDA Trưởng KT", "rwcs"),
	("Item", "ALDA Kỹ thuật", "r"), ("Item", "ALDA QC", "r"), ("Item", "ALDA Hàn", "r"),
	("Batch", "ALDA QC", "r"), ("Batch", "Quality Manager", "r"),
	("Operation", "ALDA QC", "r"), ("Operation", "ALDA Hàn", "r"), ("Operation", "ALDA Kỹ thuật", "r"),
	("Material Request", "Quality Manager", "rwc"), ("Material Request", "ALDA Trưởng KT", "rwc"),
]
for _dt in ("Project", "Task", "Work Order", "Job Card"):
	for _r in ("ALDA QC", "ALDA Hàn", "ALDA Kỹ thuật", "ALDA Trưởng KT", "ALDA Giám đốc", "Quality Manager"):
		STD_PERMS.append((_dt, _r, "r"))
PTYPES = {"r": "read", "w": "write", "c": "create", "s": "submit", "x": "cancel", "d": "delete"}


def ensure_permissions():
	from frappe.custom.doctype.property_setter.property_setter import make_property_setter
	from frappe.permissions import add_permission, update_permission_property

	# ERPNext 16 để mặc định inspected_by = "user" (không hợp lệ) → mặc định người đang đăng nhập
	make_property_setter("Quality Inspection", "inspected_by", "default", "__user", "Text", validate_fields_for_doctype=False)

	for doctype, role, flags in STD_PERMS:
		if not frappe.db.exists("DocType", doctype):
			continue
		add_permission(doctype, role, 0)
		for f in flags:
			update_permission_property(doctype, role, 0, PTYPES[f], 1, validate=False)
		for p in ("report", "export", "print"):
			update_permission_property(doctype, role, 0, p, 1, validate=False)


def ensure_settings():
	"""Ghi giá trị mặc định cho các field CHƯA từng được set (lần đầu, hoặc field mới thêm sau).

	Không đè giá trị người dùng đã chỉnh: chỉ set field chưa có dòng nào trong Singles.
	"""
	s = frappe.get_single("ALDA CIM Settings")
	changed = False
	for f in frappe.get_meta("ALDA CIM Settings").fields:
		if not f.default or f.fieldtype in ("Section Break", "Column Break", "HTML"):
			continue
		already_set = frappe.db.exists("Singles", {"doctype": "ALDA CIM Settings", "field": f.fieldname})
		if not already_set:
			s.set(f.fieldname, f.default)
			changed = True
	if changed:
		s.flags.ignore_permissions = True
		s.save()


# ───────────── Workflow ─────────────
def _state(name, style="Primary"):
	if not frappe.db.exists("Workflow State", name):
		frappe.get_doc({"doctype": "Workflow State", "workflow_state_name": name, "style": style}).insert(ignore_permissions=True)


def _action(name):
	if not frappe.db.exists("Workflow Action Master", name):
		frappe.get_doc({"doctype": "Workflow Action Master", "workflow_action_name": name}).insert(ignore_permissions=True)


def make_workflow(name, doctype, states, transitions):
	"""states: [(state, docstatus, edit_role, update_field, update_value, style)]
	transitions: [(state, action, next_state, role)]"""
	for st in states:
		_state(st[0], st[5] if len(st) > 5 else "Primary")
	for t in transitions:
		_action(t[1])
	doc = frappe.get_doc("Workflow", name) if frappe.db.exists("Workflow", name) else frappe.new_doc("Workflow")
	doc.workflow_name = name
	doc.document_type = doctype
	doc.is_active = 1
	doc.send_email_alert = 0
	doc.override_status = 0
	doc.workflow_state_field = "workflow_state"
	doc.set("states", [])
	for st in states:
		doc.append("states", {"state": st[0], "doc_status": str(st[1]), "allow_edit": st[2],
			"update_field": st[3] or None, "update_value": st[4] or None})
	doc.set("transitions", [])
	for s, a, n, r in transitions:
		doc.append("transitions", {"state": s, "action": a, "next_state": n, "allowed": r, "allow_self_approval": 1})
	doc.flags.ignore_permissions = True
	doc.save()


def ensure_workflows():
	KT, TKT, QC, QM, HAN = "ALDA Kỹ thuật", "ALDA Trưởng KT", "ALDA QC", "Quality Manager", "ALDA Hàn"
	make_workflow("ALDA - Bản vẽ", "Engineering Drawing", [
		("Nháp", 0, KT, None, None, "Warning"),
		("Chờ kiểm tra", 0, KT, None, None, "Info"),
		("Chờ duyệt", 0, TKT, None, None, "Primary"),
		("Đã duyệt", 1, TKT, None, None, "Success"),
		("Đã huỷ", 2, TKT, None, None, "Danger"),
	], [
		("Nháp", "Gửi kiểm tra", "Chờ kiểm tra", KT), ("Nháp", "Gửi kiểm tra", "Chờ kiểm tra", TKT),
		("Chờ kiểm tra", "Kiểm tra đạt", "Chờ duyệt", KT), ("Chờ kiểm tra", "Kiểm tra đạt", "Chờ duyệt", TKT),
		("Chờ kiểm tra", "Trả lại", "Nháp", KT), ("Chờ kiểm tra", "Trả lại", "Nháp", TKT),
		("Chờ duyệt", "Duyệt", "Đã duyệt", TKT), ("Chờ duyệt", "Trả lại", "Nháp", TKT),
		("Đã duyệt", "Huỷ", "Đã huỷ", TKT),
	])
	make_workflow("ALDA - MTC", "Material Test Certificate", [
		("Nháp", 0, "Stock User", None, None, "Warning"),
		("Chờ QC", 0, QC, None, None, "Info"),
		("Đã chấp nhận", 1, QC, "verification_status", "Đã chấp nhận", "Success"),
		("Từ chối", 1, QC, "verification_status", "Từ chối", "Danger"),
		("Đã huỷ", 2, QM, None, None, "Danger"),
	], [
		("Nháp", "Gửi QC", "Chờ QC", "Stock User"), ("Nháp", "Gửi QC", "Chờ QC", "Purchase User"), ("Nháp", "Gửi QC", "Chờ QC", QC),
		("Chờ QC", "Chấp nhận", "Đã chấp nhận", QC), ("Chờ QC", "Chấp nhận", "Đã chấp nhận", QM),
		("Chờ QC", "Từ chối", "Từ chối", QC), ("Chờ QC", "Từ chối", "Từ chối", QM),
		("Chờ QC", "Trả lại", "Nháp", QC),
		("Đã chấp nhận", "Huỷ", "Đã huỷ", QM), ("Từ chối", "Huỷ", "Đã huỷ", QM),
	])
	for wf, dt, maker, approver in (("ALDA - WPS", "WPS", HAN, TKT), ("ALDA - PQR", "PQR", HAN, TKT),
			("ALDA - WPQ", "Welder Qualification", HAN, QM), ("ALDA - ITP", "ITP", QC, QM)):
		make_workflow(wf, dt, [
			("Nháp", 0, maker, None, None, "Warning"),
			("Chờ duyệt", 0, approver, None, None, "Info"),
			("Đã duyệt", 1, approver, None, None, "Success"),
			("Đã huỷ", 2, approver, None, None, "Danger"),
		], [
			("Nháp", "Gửi duyệt", "Chờ duyệt", maker), ("Nháp", "Gửi duyệt", "Chờ duyệt", approver),
			("Chờ duyệt", "Duyệt", "Đã duyệt", approver), ("Chờ duyệt", "Trả lại", "Nháp", approver),
			("Đã duyệt", "Huỷ", "Đã huỷ", approver),
		])


# ───────────── Mẫu hồ sơ ─────────────
DOSSIER_ITEMS = [
	("Bản vẽ đã duyệt", "Bản vẽ đã duyệt", 1, ""),
	("Kế hoạch kiểm tra (ITP)", "ITP", 1, ""),
	("Chứng chỉ vật liệu (MTC)", "MTC vật tư", 1, "Mỗi Heat No. đã xuất cho đơn"),
	("Quy trình hàn (WPS)", "WPS", 1, ""),
	("Chứng chỉ thợ hàn (WPQ)", "WPQ thợ hàn", 1, ""),
	("Nhật ký mối hàn / Weld map", "Nhật ký mối hàn", 1, ""),
	("Báo cáo NDE", "Phiếu NDE", 1, ""),
	("Biên bản thử áp", "Phiếu thử áp", 1, ""),
	("Biên bản kiểm tra kích thước", "Phiếu kiểm kích thước", 1, ""),
	("Phiếu không phù hợp (NCR) đã đóng", "NCR đã đóng", 0, ""),
	("Báo cáo dữ liệu nhà sản xuất (MDR / U-1A)", "Thủ công", 1, "Bản ký của QC Manager"),
	("Giấy hiệu chuẩn đồng hồ áp suất", "Thủ công", 1, ""),
	("Biên bản kiểm định / đăng kiểm", "Thủ công", 0, "Nếu hợp đồng yêu cầu"),
]


# Bộ hồ sơ một đơn nồi hơi — theo đúng danh mục của hồ sơ thật "Nồi hơi đốt dầu 6500 kg/h" (job 26-318).
BOILER_DOSSIER_ITEMS = [
	("Bản vẽ chế tạo đã duyệt (cây 6.5-x)", "Bản vẽ đã duyệt", 1, ""),
	("Bản vẽ nguyên lý P&ID / PFD + thuyết minh công nghệ", "Thủ công", 1, "Mục 1 và 2-1 của HSMT"),
	("Bảng đối chiếu thông số giữa HSMT / bản vẽ / lý lịch", "Đối chiếu thông số", 1, "Không còn mâu thuẫn (VD vỏ bảo ôn, công suất quạt)"),
	("Kế hoạch kiểm tra (ITP)", "ITP", 1, ""),
	("Chứng chỉ vật liệu (MTC) + C/O", "MTC vật tư", 1, "Mỗi Heat No. đã xuất cho đơn"),
	("Kết quả thử lại vật liệu (Quatest)", "Thủ công", 0, "Nếu hợp đồng / TPI yêu cầu"),
	("Quy trình hàn (WPS)", "WPS", 1, "WPS riêng cho thân sinh hơi"),
	("Chứng chỉ thợ hàn (WPQ)", "WPQ thợ hàn", 1, ""),
	("Nhật ký mối hàn / Weld map", "Nhật ký mối hàn", 1, ""),
	("Báo cáo NDE", "Phiếu NDE", 1, ""),
	("Biên bản thử áp", "Phiếu thử áp", 1, ""),
	("Biên bản kiểm tra kích thước", "Phiếu kiểm kích thước", 1, ""),
	("Phiếu không phù hợp (NCR) đã đóng", "NCR đã đóng", 0, ""),
	("Lý lịch nồi hơi (QCVN 01:2008 / TCVN 12728:2019)", "Thủ công", 1, ""),
	("Hướng dẫn vận hành nồi hơi + xử lý nước + quy trình bảo dưỡng", "Thủ công", 1, "Mục 3-1, 3-2, 3-3"),
	("Tem nhãn thiết bị (nồi, bộ hâm, cyclon, góp hơi, softener, quạt)", "Thủ công", 1, "Mục 4-2"),
	("Phương án lắp đặt / đấu nối hệ cũ / biện pháp thi công", "Thủ công", 0, "Mục 5, 6"),
	("Giấy hiệu chuẩn đồng hồ áp suất", "Thủ công", 1, ""),
	("Biên bản kiểm định an toàn", "Thủ công", 1, "Nồi hơi thuộc danh mục phải kiểm định"),
]


def ensure_dossier_template():
	for name, items, default in (("Bình áp lực ASME VIII-1", DOSSIER_ITEMS, 1), ("Nồi hơi (QCVN 01:2008)", BOILER_DOSSIER_ITEMS, 0)):
		if frappe.db.exists("Dossier Template", name):
			continue
		frappe.get_doc({"doctype": "Dossier Template", "template_name": name, "is_default": default,
			"items": [{"category": c, "source": s, "required": r, "description": d} for c, s, r, d in items]}
		).insert(ignore_permissions=True)


NCR_PROCEDURE = "QT-ALDA-08 Kiểm soát sản phẩm không phù hợp"


def ensure_quality_procedure():
	if not frappe.db.exists("Quality Procedure", NCR_PROCEDURE):
		frappe.get_doc({"doctype": "Quality Procedure", "quality_procedure_name": NCR_PROCEDURE,
			"processes": [{"process_description": "Phát hiện → lập NCR → xác định nguyên nhân → chọn hướng xử lý → "
				"(nhân nhượng: người khác duyệt) → khắc phục → QM đóng NCR"}]}).insert(ignore_permissions=True)


# ───────────── Agent ─────────────
A2A = "delegate_task\nmy_tasks\ncomplete_task"
# Ai được giao việc cho ai (A2A). Agent Hồ sơ là đầu mối: hỏi Vật tư / Hàn / Kỹ thuật khi thiếu hồ sơ.
DELEGATES = {
	"document-agent": "material-agent\nwelding-agent\nengineering-agent",
	"engineering-agent": "material-agent\nwelding-agent",
	"material-agent": "document-agent",
	"welding-agent": "document-agent",
}
AGENTS = [
	("material-agent", "Agent Vật tư", "Rà vật tư áp lực: lô thiếu Heat No., Heat chưa có MTC được chấp nhận, MTC chờ QC quá hạn, "
		"vật tư sắp xuất cho lệnh SX chưa đủ chứng chỉ.",
		"order_status\nlist_active_orders\nmtc_gaps\nwork_order_readiness\nsearch_knowledge\npropose_action\ntrace_graph\nheat_impact\n" + A2A),
	("document-agent", "Agent Hồ sơ", "Theo dõi bộ hồ sơ chất lượng từng mã đơn, chỉ ra hạng mục thiếu, nhắc người phụ trách.",
		"order_status\ndossier_gaps\nlist_active_orders\nsearch_knowledge\npropose_action\ntrace_graph\n" + A2A),
	("welding-agent", "Agent Hàn", "Rà WPQ sắp hết hạn, mối hàn chưa NDE, thợ hàn không đủ điều kiện cho mối hàn kế hoạch.",
		"order_status\nlist_active_orders\nwelding_status\ncheck_welder\nsearch_knowledge\npropose_action\ntrace_graph\n" + A2A),
	("engineering-agent", "Agent Kỹ thuật", "Rà bản vẽ chờ duyệt, BOM theo bản vẽ đã bị thay thế, lệnh SX thiếu ITP.",
		"order_status\nlist_active_orders\nengineering_status\nwork_order_readiness\nsearch_knowledge\npropose_action\ntrace_graph\n" + A2A),
]


def ensure_agents():
	for agent_id, title, desc, tools in AGENTS:
		email = f"{agent_id}@alda.local"
		if not frappe.db.exists("User", email):
			u = frappe.get_doc({"doctype": "User", "email": email, "first_name": title, "user_type": "System User",
				"send_welcome_email": 0, "language": "vi", "roles": [{"role": "ALDA Agent"}]})
			u.flags.ignore_permissions = True
			u.insert()
		if frappe.db.exists("Agent Profile", agent_id):
			# bổ sung tool mặc định còn thiếu (không gỡ tool quản trị viên đã thêm)
			cur = frappe.db.get_value("Agent Profile", agent_id, "allowed_tools") or ""
			have = [t.strip() for t in cur.splitlines() if t.strip()]
			add = [t for t in tools.splitlines() if t not in have]
			if add:
				frappe.db.set_value("Agent Profile", agent_id, "allowed_tools", "\n".join(have + add))
			if DELEGATES.get(agent_id) and not frappe.db.get_value("Agent Profile", agent_id, "can_delegate_to"):
				frappe.db.set_value("Agent Profile", agent_id, "can_delegate_to", DELEGATES[agent_id])
		else:
			frappe.get_doc({"doctype": "Agent Profile", "agent_id": agent_id, "title": title, "enabled": 1,
				"erp_user": email, "description": desc, "allowed_tools": tools,
				"allowed_actions": "Cảnh báo\nĐề xuất\nTạo NCR nháp\nTạo phiếu kiểm nháp\nCập nhật hồ sơ",
				"schedule": "Hằng ngày", "can_delegate_to": DELEGATES.get(agent_id, "")}).insert(ignore_permissions=True)


def flag_existing_masters():
	from alda_cim.alda_cim.doctype.alda_cim_settings.alda_cim_settings import lines

	s = frappe.get_single("ALDA CIM Settings")
	for g in lines(s.mtc_item_groups):
		frappe.db.sql("update tabItem set custom_requires_mtc=1 where item_group=%s and has_batch_no=1", g)
	for g in lines(s.finished_item_groups):
		frappe.db.sql("update tabItem set custom_requires_drawing=1 where item_group=%s", g)
	frappe.db.sql("update tabOperation set custom_is_welding=1 where name like 'Hàn%%'")


def backfill_projects():
	"""Đơn có trước khi cài alda_cim: thêm mốc T0–T9 và bộ hồ sơ."""
	from alda_cim.alda_engineering.doctype.project_dossier.project_dossier import ensure_dossier
	from alda_cim.milestones import ensure_tasks

	for p in frappe.get_all("Project", filters={"status": ["!=", "Cancelled"]}, pluck="name"):
		ensure_tasks(p)
		ensure_dossier(p)


# ───────────── Workspace ─────────────
def ensure_workspace():
	name = "ALDA CIM"
	shortcuts = [
		("Mã đơn (Dự án)", "Project"), ("Bản vẽ", "Engineering Drawing"), ("ITP", "ITP"),
		("Chứng chỉ vật liệu", "Material Test Certificate"), ("Mối hàn", "Weld Joint"), ("WPS", "WPS"),
		("Thợ hàn (WPQ)", "Welder Qualification"), ("Phiếu kiểm tra", "Quality Inspection"),
		("NCR", "Non Conformance"), ("Hồ sơ theo đơn", "Project Dossier"), ("Đề xuất của agent", "Agent Action"), ("Việc giao giữa agent", "Agent Task"),
		("Cấu hình cổng chặn", "ALDA CIM Settings"),
	]
	cards = [
		("Kỹ thuật", ["Engineering Drawing", "BOM", "Project Dossier", "Dossier Template"]),
		("Hàn", ["WPS", "PQR", "Welder Qualification", "Weld Joint"]),
		("Chất lượng", ["ITP", "ITP Release", "Material Test Certificate", "Quality Inspection", "Non Conformance"]),
		("Sản xuất", ["Work Order", "Job Card", "Stock Entry", "Operation"]),
		("AI Agent", ["Agent Action", "Agent Task", "Agent Profile", "Knowledge Document"]),
	]
	content = [{"id": "h1", "type": "header", "data": {"text": "<span class=\"h4\"><b>ALDA — Kỹ thuật, Hàn, Chất lượng</b></span>", "col": 12}}]
	content += [{"id": f"s{i}", "type": "shortcut", "data": {"shortcut_name": label, "col": 3}} for i, (label, _) in enumerate(shortcuts)]
	content += [{"id": f"c{i}", "type": "card", "data": {"card_name": title, "col": 4}} for i, (title, _) in enumerate(cards)]
	ws = frappe.get_doc("Workspace", name) if frappe.db.exists("Workspace", name) else frappe.new_doc("Workspace")
	ws.update({"label": name, "title": name, "module": "ALDA CIM", "public": 1, "icon": "tool", "sequence_id": 1,
		"content": json.dumps(content, ensure_ascii=False)})
	if ws.is_new():
		ws.name = name
	ws.set("shortcuts", [{"label": label, "type": "DocType", "link_to": dt, "doc_view": "List"} for label, dt in shortcuts])
	links = []
	for title, dts in cards:
		links.append({"type": "Card Break", "label": title})
		links += [{"type": "Link", "label": dt, "link_type": "DocType", "link_to": dt} for dt in dts]
	ws.set("links", links)
	ws.flags.ignore_permissions = True
	ws.save()


def issue_agent_keys():
	"""In ra các dòng .env chứa API key/secret của từng agent (tạo mới secret mỗi lần gọi).

	Dùng: bench --site frontend execute alda_cim.setup.issue_agent_keys > agents/.env.agents
	"""
	from frappe.core.doctype.user.user import generate_keys

	lines = []
	for p in frappe.get_all("Agent Profile", fields=["name", "erp_user"]):
		frappe.set_user("Administrator")
		res = generate_keys(p.erp_user)
		key = frappe.db.get_value("User", p.erp_user, "api_key")
		env = p.name.upper().replace("-", "_")
		lines.append(f"ERP_KEY_{env}={key}:{res['api_secret']}")
	frappe.db.commit()
	print("\n".join(lines))
