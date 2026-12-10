"""Đặc tả DocType của app alda_cim (nguồn để sinh file JSON chuẩn Frappe).

Chạy:  python erpnext/apps/alda_cim/tools/gen_doctypes.py
Sinh ra alda_cim/<module>/doctype/<tên>/<tên>.json (+ __init__.py, + <tên>.py nếu chưa có).
Sau khi sinh: docker exec alda-erpnext-backend-1 bench --site frontend migrate

Mỗi trường: (fieldname, fieldtype, label, options, {thuộc tính khác})
Các fieldtype đặc biệt: "SB" = Section Break, "CB" = Column Break, "TB" = Tab Break.
"""

R = {"reqd": 1}
RO = {"read_only": 1}
NC = {"no_copy": 1}
LV = {"in_list_view": 1}
SF = {"in_standard_filter": 1}


def m(*ds):
	out = {}
	for d in ds:
		out.update(d)
	return out


# Bộ quyền dùng lại
def perms(*rows):
	"""rows: (role, 'rwcdsxa' flags) — r=read w=write c=create d=delete s=submit x=cancel a=amend"""
	out = []
	for role, flags in rows:
		p = {"role": role, "read": 1 if "r" in flags else 0, "write": 1 if "w" in flags else 0,
			"create": 1 if "c" in flags else 0, "delete": 1 if "d" in flags else 0,
			"submit": 1 if "s" in flags else 0, "cancel": 1 if "x" in flags else 0,
			"amend": 1 if "a" in flags else 0, "report": 1, "export": 1, "print": 1, "email": 1, "share": 1}
		out.append(p)
	return out


ALL_READ = [("ALDA Giám đốc", "r"), ("ALDA Agent", "r"), ("Manufacturing User", "r"), ("Stock User", "r"),
	("Purchase User", "r"), ("Sales User", "r")]

DOCTYPES = []


def dt(name, module, fields, **kw):
	DOCTYPES.append({"name": name, "module": module, "fields": fields, **kw})


# ───────────────────────────── ALDA Quality ─────────────────────────────
dt("MTC Chemical", "ALDA Quality", istable=True, fields=[
	("element", "Data", "Nguyên tố", None, m(R, LV, {"columns": 2})),
	("value", "Float", "Giá trị (%)", None, m(R, LV, {"precision": "4", "columns": 2})),
	("min_value", "Float", "Min (%)", None, m(LV, {"precision": "4", "columns": 2})),
	("max_value", "Float", "Max (%)", None, m(LV, {"precision": "4", "columns": 2})),
	("result", "Select", "Kết quả", "\nĐạt\nKhông đạt", m(RO, LV, {"columns": 2})),
])

dt("MTC Mechanical", "ALDA Quality", istable=True, fields=[
	("property", "Select", "Chỉ tiêu", "Giới hạn chảy (YS)\nGiới hạn bền (UTS)\nĐộ giãn dài\nĐộ dai va đập\nĐộ cứng\nKhác", m(R, LV, {"columns": 3})),
	("unit", "Data", "Đơn vị", None, m(LV, {"columns": 1})),
	("value", "Float", "Giá trị", None, m(R, LV, {"columns": 2})),
	("min_value", "Float", "Min", None, m(LV, {"columns": 1})),
	("max_value", "Float", "Max", None, m(LV, {"columns": 1})),
	("result", "Select", "Kết quả", "\nĐạt\nKhông đạt", m(RO, LV, {"columns": 2})),
])

dt("Material Test Certificate", "ALDA Quality", submittable=True, autoname="MTC-.YYYY.-.#####",
	title_field="certificate_no", search_fields="batch_no,heat_no,certificate_no,item_code", fields=[
	("item_code", "Link", "Vật tư", "Item", m(R, LV, SF)),
	("item_name", "Data", "Tên vật tư", None, m(RO, {"fetch_from": "item_code.item_name"})),
	("batch_no", "Link", "Lô (Batch)", "Batch", m(R, LV, SF, {"description": "Lô trong ERPNext = Heat No. của vật tư"})),
	("heat_no", "Data", "Heat No.", None, m(RO, LV, SF, {"fetch_from": "batch_no.custom_heat_no"})),
	("CB", "CB", "", None, {}),
	("supplier", "Link", "Nhà cung cấp", "Supplier", m(SF)),
	("purchase_receipt", "Link", "Phiếu nhập", "Purchase Receipt", {}),
	("verification_status", "Select", "Trạng thái kiểm tra", "Chờ kiểm tra\nĐã chấp nhận\nTừ chối", m(RO, LV, SF, NC, {"default": "Chờ kiểm tra", "allow_on_submit": 1})),
	("SB", "SB", "Chứng chỉ", None, {}),
	("certificate_no", "Data", "Số chứng chỉ", None, m(R)),
	("certificate_type", "Select", "Loại chứng chỉ", "EN 10204 3.1\nEN 10204 3.2\nEN 10204 2.2\nCO/CQ", m(R, {"default": "EN 10204 3.1"})),
	("issue_date", "Date", "Ngày cấp", None, {}),
	("CB", "CB", "", None, {}),
	("material_spec", "Data", "Mác vật liệu (spec)", None, m(R, {"description": "VD: SA-516 Gr.70, SA-240 304L"})),
	("manufacturer", "Data", "Nhà sản xuất (mill)", None, {}),
	("thickness_mm", "Float", "Chiều dày (mm)", None, {}),
	("attachment", "Attach", "File chứng chỉ gốc", None, m(R)),
	("SB", "SB", "Xuất xứ & thử lại", None, {"collapsible": 1}),
	("co_no", "Data", "Số C/O", None, {"description": "Chứng nhận xuất xứ đi kèm lô hàng"}),
	("co_form", "Select", "Mẫu C/O", "\nForm E\nForm AK\nForm D\nForm VK\nKhác\nKhông có", {}),
	("co_attachment", "Attach", "File C/O", None, {}),
	("CB", "CB", "", None, {}),
	("retest_required", "Check", "Yêu cầu thử lại tại phòng thí nghiệm độc lập", None, {"description": "VD: hợp đồng / TPI yêu cầu thử lại tại Quatest"}),
	("retest_lab", "Data", "Phòng thí nghiệm", None, {"depends_on": "retest_required"}),
	("retest_report_no", "Data", "Số kết quả thử lại", None, {"depends_on": "retest_required"}),
	("retest_result", "Select", "Kết quả thử lại", "\nĐạt\nKhông đạt", {"depends_on": "retest_required"}),
	("retest_attachment", "Attach", "File kết quả thử lại", None, {"depends_on": "retest_required"}),
	("SB", "SB", "Thành phần hoá học", None, {}),
	("chemical", "Table", "Thành phần hoá học", "MTC Chemical", {}),
	("SB", "SB", "Cơ tính", None, {}),
	("mechanical", "Table", "Cơ tính", "MTC Mechanical", {}),
	("SB", "SB", "Kiểm tra", None, {}),
	("verified_by", "Link", "Người kiểm tra", "User", m(RO, NC, {"allow_on_submit": 1})),
	("verified_on", "Datetime", "Thời điểm kiểm tra", None, m(RO, NC, {"allow_on_submit": 1})),
	("CB", "CB", "", None, {}),
	("remarks", "Small Text", "Ghi chú", None, {}),
], permissions=perms(("ALDA QC", "rwcs"), ("Quality Manager", "rwcdsxa"), ("Stock User", "rwc"),
	("Purchase User", "rwc"), ("ALDA Giám đốc", "r"), ("ALDA Agent", "r"), ("Manufacturing User", "r")))

dt("ITP Item", "ALDA Quality", istable=True, fields=[
	("seq", "Int", "TT", None, m(R, LV, {"columns": 1})),
	("activity", "Data", "Hoạt động kiểm tra", None, m(R, LV, {"columns": 3})),
	("stage", "Select", "Giai đoạn", "Đầu vào\nTrong quá trình\nCuối cùng", m(R, LV, {"columns": 1})),
	("operation", "Link", "Công đoạn", "Operation", m(LV, {"columns": 2})),
	("point_type", "Select", "Loại điểm", "H - Hold\nW - Witness\nR - Review\nM - Monitor", m(R, LV, {"columns": 1})),
	("inspection_template", "Link", "Mẫu kiểm tra", "Quality Inspection Template", m(LV, {"columns": 2})),
	("acceptance_criteria", "Small Text", "Tiêu chí chấp nhận", None, {}),
	("reference_doc", "Data", "Tài liệu tham chiếu", None, {"description": "VD: ASME VIII-1 UG-99, bản vẽ, WPS"}),
	("responsible", "Select", "Bên thực hiện / chứng kiến", "ALDA QC\nKhách hàng\nTPI / Đăng kiểm", {"default": "ALDA QC"}),
	("record_required", "Check", "Bắt buộc có hồ sơ", None, {"default": "1"}),
])

dt("ITP", "ALDA Quality", submittable=True, autoname="ITP-.YYYY.-.####", title_field="title",
	search_fields="project,item_code", fields=[
	("title", "Data", "Tiêu đề", None, m(R, LV)),
	("project", "Link", "Mã đơn (Dự án)", "Project", m(R, LV, SF)),
	("item_code", "Link", "Sản phẩm", "Item", m(R, LV, SF)),
	("CB", "CB", "", None, {}),
	("revision", "Data", "Phiên bản", None, m(R, {"default": "0"})),
	("design_code", "Data", "Tiêu chuẩn thiết kế", None, {"default": "ASME VIII Div.1"}),
	("customer_approved", "Check", "Khách đã chấp thuận ITP", None, {}),
	("SB", "SB", "Các điểm kiểm tra", None, {}),
	("items", "Table", "Điểm kiểm tra", "ITP Item", m(R)),
	("SB", "SB", "Duyệt", None, {}),
	("approved_by", "Link", "Người duyệt", "User", m(RO, NC)),
	("CB", "CB", "", None, {}),
	("remarks", "Small Text", "Ghi chú", None, {}),
], permissions=perms(("ALDA QC", "rwc"), ("Quality Manager", "rwcdsxa"), ("ALDA Kỹ thuật", "rwc"),
	*ALL_READ))

dt("ITP Release", "ALDA Quality", submittable=True, autoname="ITPR-.YYYY.-.#####", search_fields="itp,job_card,work_order",
	fields=[
	("itp", "Link", "ITP", "ITP", m(R, LV, SF)),
	("project", "Link", "Mã đơn", "Project", m(RO, LV, SF, {"fetch_from": "itp.project"})),
	("itp_seq", "Int", "TT điểm kiểm tra", None, m(R, LV)),
	("activity", "Data", "Hoạt động", None, m(RO)),
	("point_type", "Data", "Loại điểm", None, m(RO, LV)),
	("CB", "CB", "", None, {}),
	("work_order", "Link", "Lệnh sản xuất", "Work Order", m(SF)),
	("job_card", "Link", "Phiếu công đoạn", "Job Card", m(SF)),
	("quality_inspection", "Link", "Phiếu kiểm tra", "Quality Inspection", {}),
	("SB", "SB", "Kết quả", None, {}),
	("result", "Select", "Kết quả", "Cho phép làm tiếp\nKhông đạt", m(R, LV, {"default": "Cho phép làm tiếp"})),
	("released_by", "Link", "Người xác nhận", "User", m(RO)),
	("CB", "CB", "", None, {}),
	("witness_name", "Data", "Người chứng kiến (khách / TPI)", None, {}),
	("remarks", "Small Text", "Ghi chú", None, {}),
], permissions=perms(("ALDA QC", "rwcs"), ("Quality Manager", "rwcdsxa"), *ALL_READ))

# ───────────────────────────── ALDA Welding ─────────────────────────────
PROCESSES = "SMAW\nGTAW\nGMAW\nFCAW\nSAW\nGTAW+SMAW"

dt("PQR Test", "ALDA Welding", istable=True, fields=[
	("test_type", "Select", "Loại thử", "Kéo (Tensile)\nUốn (Guided Bend)\nVa đập (Impact)\nMacro\nĐộ cứng", m(R, LV, {"columns": 2})),
	("specimen", "Data", "Mẫu", None, m(LV, {"columns": 2})),
	("value", "Data", "Kết quả đo", None, m(LV, {"columns": 3})),
	("acceptable", "Select", "Đánh giá", "Đạt\nKhông đạt", m(R, LV, {"columns": 2})),
])

dt("PQR", "ALDA Welding", submittable=True, autoname="field:pqr_no", title_field="pqr_no", fields=[
	("pqr_no", "Data", "Số PQR", None, m(R, LV, {"unique": 1})),
	("welding_process", "Select", "Quá trình hàn", PROCESSES, m(R, LV, SF)),
	("code_edition", "Data", "Tiêu chuẩn", None, {"default": "ASME IX"}),
	("CB", "CB", "", None, {}),
	("base_spec", "Data", "Vật liệu cơ bản (spec)", None, m(R)),
	("base_p_no", "Data", "P-No.", None, m(R, LV)),
	("base_group_no", "Data", "Group No.", None, {}),
	("SB", "SB", "Biến số", None, {}),
	("test_thickness_mm", "Float", "Chiều dày mẫu thử T (mm)", None, m(R)),
	("qualified_t_min", "Float", "Chiều dày đủ điều kiện min (mm)", None, m(RO, {"description": "Tự tính theo QW-451.1"})),
	("qualified_t_max", "Float", "Chiều dày đủ điều kiện max (mm)", None, m(RO)),
	("CB", "CB", "", None, {}),
	("filler_spec", "Data", "Vật liệu hàn (SFA)", None, {}),
	("filler_f_no", "Data", "F-No.", None, {}),
	("filler_a_no", "Data", "A-No.", None, {}),
	("position", "Data", "Tư thế hàn mẫu", None, {}),
	("preheat_c", "Float", "Gia nhiệt trước (°C)", None, {}),
	("pwht", "Select", "Nhiệt luyện sau hàn (PWHT)", "Không\nCó", {"default": "Không"}),
	("impact_tested", "Check", "Có thử va đập", None, {}),
	("SB", "SB", "Kết quả thử", None, {}),
	("tests", "Table", "Kết quả thử", "PQR Test", m(R)),
	("attachment", "Attach", "Hồ sơ PQR (bản ký)", None, m(R)),
	("approved_by", "Link", "Người duyệt", "User", m(RO, NC)),
], permissions=perms(("ALDA Hàn", "rwc"), ("ALDA Trưởng KT", "rwcs"), ("Quality Manager", "rwcdsxa"), *ALL_READ))

dt("WPS PQR", "ALDA Welding", istable=True, fields=[
	("pqr", "Link", "PQR hỗ trợ", "PQR", m(R, LV)),
	("welding_process", "Data", "Quá trình", None, m(RO, LV, {"fetch_from": "pqr.welding_process"})),
	("qualified_t_min", "Float", "T min", None, m(RO, LV, {"fetch_from": "pqr.qualified_t_min"})),
	("qualified_t_max", "Float", "T max", None, m(RO, LV, {"fetch_from": "pqr.qualified_t_max"})),
])

dt("WPS", "ALDA Welding", submittable=True, autoname="format:{wps_no}-R{revision}", title_field="wps_no",
	search_fields="wps_no,welding_process", fields=[
	("wps_no", "Data", "Số WPS", None, m(R, LV, SF)),
	("revision", "Data", "Phiên bản", None, m(R, LV, {"default": "0"})),
	("welding_process", "Select", "Quá trình hàn", PROCESSES, m(R, LV, SF)),
	("CB", "CB", "", None, {}),
	("status", "Select", "Hiệu lực", "Nháp\nĐang hiệu lực\nHết hiệu lực", m(RO, LV, NC, {"default": "Nháp", "allow_on_submit": 1})),
	("joint_design", "Small Text", "Thiết kế liên kết", None, {}),
	("SB", "SB", "Phạm vi áp dụng", None, {}),
	("base_p_no", "Data", "P-No. vật liệu cơ bản", None, m(R)),
	("t_min", "Float", "Chiều dày min (mm)", None, m(R)),
	("t_max", "Float", "Chiều dày max (mm)", None, m(R)),
	("positions", "Data", "Tư thế cho phép", None, m(R, {"description": "Cách nhau bởi dấu phẩy. VD: 1G,2G,3G,1F,2F"})),
	("CB", "CB", "", None, {}),
	("filler_spec", "Data", "Vật liệu hàn (SFA/AWS)", None, m(R)),
	("filler_f_no", "Data", "F-No.", None, {}),
	("current_type", "Select", "Dòng điện", "DCEP\nDCEN\nAC", {}),
	("shielding_gas", "Data", "Khí bảo vệ", None, {}),
	("preheat_min_c", "Float", "Gia nhiệt trước min (°C)", None, {}),
	("interpass_max_c", "Float", "Nhiệt độ giữa lớp max (°C)", None, {}),
	("pwht", "Select", "PWHT", "Không\nCó", {"default": "Không"}),
	("SB", "SB", "PQR hỗ trợ", None, {}),
	("supporting_pqrs", "Table", "PQR hỗ trợ", "WPS PQR", m(R)),
	("attachment", "Attach", "WPS (bản ký)", None, m(R)),
	("approved_by", "Link", "Người duyệt", "User", m(RO, NC)),
], permissions=perms(("ALDA Hàn", "rwc"), ("ALDA Trưởng KT", "rwcsx"), ("Quality Manager", "rwcdsxa"), *ALL_READ))

dt("Welder Qualification", "ALDA Welding", submittable=True, autoname="WPQ-.YYYY.-.####", title_field="welder_name",
	search_fields="welder,welder_stamp,welding_process", fields=[
	("welder", "Link", "Thợ hàn", "Employee", m(R, LV, SF)),
	("welder_name", "Data", "Họ tên", None, m(RO, LV, {"fetch_from": "welder.employee_name"})),
	("welder_stamp", "Data", "Số hiệu thợ hàn (stamp)", None, m(R, LV)),
	("CB", "CB", "", None, {}),
	("welding_process", "Select", "Quá trình hàn", PROCESSES, m(R, LV, SF)),
	("test_wps", "Link", "WPS dùng khi thi", "WPS", {}),
	("status", "Select", "Hiệu lực", "Nháp\nCòn hiệu lực\nHết hiệu lực", m(RO, LV, NC, {"default": "Nháp", "allow_on_submit": 1})),
	("SB", "SB", "Phạm vi đủ điều kiện (QW-452 / QW-461)", None, {}),
	("positions_qualified", "Data", "Tư thế đủ điều kiện", None, m(R, {"description": "Cách nhau bởi dấu phẩy. VD: 1G,2G,3G,1F,2F,3F"})),
	("t_min", "Float", "Chiều dày min (mm)", None, m(R)),
	("t_max", "Float", "Chiều dày max (mm)", None, m(R)),
	("CB", "CB", "", None, {}),
	("filler_f_no", "Data", "F-No.", None, {}),
	("test_method", "Select", "Phương pháp đánh giá", "Thử uốn\nChụp phim (RT)\nSiêu âm (UT)", m(R)),
	("test_date", "Date", "Ngày thi", None, m(R)),
	("result", "Select", "Kết quả", "Đạt\nKhông đạt", m(R, LV)),
	("SB", "SB", "Duy trì hiệu lực (QW-322)", None, {}),
	("continuity_last_date", "Date", "Lần hàn gần nhất bằng quá trình này", None, m(RO, NC, {"allow_on_submit": 1})),
	("valid_until", "Date", "Hiệu lực đến", None, m(RO, LV, NC, {"allow_on_submit": 1, "description": "Mốc gần nhất (ngày thi hoặc lần hàn gần nhất) + 6 tháng"})),
	("CB", "CB", "", None, {}),
	("attachment", "Attach", "Chứng chỉ WPQ (bản ký)", None, m(R)),
	("approved_by", "Link", "Người duyệt", "User", m(RO, NC)),
], permissions=perms(("ALDA Hàn", "rwc"), ("Quality Manager", "rwcdsxa"), ("ALDA Trưởng KT", "rws"), *ALL_READ))

dt("Weld Joint Welder", "ALDA Welding", istable=True, fields=[
	("welder", "Link", "Thợ hàn", "Employee", m(R, LV, {"columns": 3})),
	("welder_name", "Data", "Họ tên", None, m(RO, LV, {"fetch_from": "welder.employee_name", "columns": 3})),
	("wpq", "Link", "WPQ áp dụng", "Welder Qualification", m(RO, LV, {"columns": 2})),
	("stamp", "Data", "Stamp", None, m(RO, LV, {"columns": 2})),
])

dt("Weld Joint", "ALDA Welding", submittable=True, autoname="format:{project}-{joint_no}", title_field="joint_no",
	search_fields="project,joint_no,wps", fields=[
	("project", "Link", "Mã đơn", "Project", m(R, LV, SF)),
	("joint_no", "Data", "Số mối hàn", None, m(R, LV, {"description": "Theo Weld Map. VD: L1, C2, N3"})),
	("joint_category", "Select", "Loại mối (UW-3)", "A - Mối dọc\nB - Mối vòng\nC - Mối bích\nD - Mối đầu nối", m(R, LV)),
	("drawing", "Link", "Bản vẽ / Weld Map", "Engineering Drawing", m(R)),
	("CB", "CB", "", None, {}),
	("work_order", "Link", "Lệnh sản xuất", "Work Order", m(SF)),
	("job_card", "Link", "Phiếu công đoạn", "Job Card", m(SF)),
	("weld_date", "Date", "Ngày hàn", None, m(R, {"default": "Today"})),
	("SB", "SB", "Thông số", None, {}),
	("wps", "Link", "WPS", "WPS", m(R, LV, SF)),
	("welding_process", "Data", "Quá trình", None, m(RO, {"fetch_from": "wps.welding_process"})),
	("CB", "CB", "", None, {}),
	("thickness_mm", "Float", "Chiều dày (mm)", None, m(R)),
	("position", "Data", "Tư thế", None, m(R, {"description": "VD: 1G, 2G, 3G"})),
	("SB", "SB", "Thợ hàn", None, {}),
	("welders", "Table", "Thợ hàn", "Weld Joint Welder", m(R)),
	("SB", "SB", "Kiểm tra", None, {}),
	("visual_result", "Select", "Kiểm tra bằng mắt (VT)", "Chưa kiểm\nĐạt\nKhông đạt", m(R, {"default": "Chưa kiểm"})),
	("nde_method", "Select", "NDE yêu cầu", "Không\nRT\nUT\nPT\nMT", m(R, {"default": "Không"})),
	("nde_extent", "Select", "Mức NDE", "\nToàn bộ (Full)\nĐiểm (Spot)", {}),
	("CB", "CB", "", None, {}),
	("nde_inspection", "Link", "Phiếu NDE", "Quality Inspection", {}),
	("nde_status", "Data", "Kết quả NDE", None, m(RO, {"fetch_from": "nde_inspection.status"})),
	("repair_count", "Int", "Số lần sửa", None, m(RO, NC, {"allow_on_submit": 1})),
], permissions=perms(("ALDA Hàn", "rwcs"), ("ALDA QC", "rwcs"), ("Quality Manager", "rwcdsxa"),
	("Manufacturing User", "rwc"), ("ALDA Giám đốc", "r"), ("ALDA Agent", "r")))

# ───────────────────────────── ALDA Engineering ─────────────────────────────
dt("Engineering Drawing", "ALDA Engineering", submittable=True, autoname="format:{drawing_no}-R{revision}",
	title_field="title", search_fields="drawing_no,project,item_code", fields=[
	("drawing_no", "Data", "Số bản vẽ", None, m(R, LV, SF)),
	("revision", "Data", "Phiên bản (Rev)", None, m(R, LV, {"default": "0"})),
	("title", "Data", "Tên bản vẽ", None, m(R)),
	("drawing_type", "Select", "Loại", "Bản vẽ tổng\nBản vẽ chế tạo\nBản vẽ chi tiết\nWeld Map\nNozzle schedule", m(R, {"default": "Bản vẽ tổng"})),
	("CB", "CB", "", None, {}),
	("project", "Link", "Mã đơn", "Project", m(LV, SF)),
	("item_code", "Link", "Sản phẩm", "Item", m(R, LV, SF)),
	("status", "Select", "Hiệu lực", "Nháp\nĐang hiệu lực\nĐã thay thế", m(RO, LV, SF, NC, {"default": "Nháp", "allow_on_submit": 1})),
	("superseded_by", "Link", "Thay thế bởi", "Engineering Drawing", m(RO, NC, {"allow_on_submit": 1})),
	("parent_drawing", "Link", "Bản vẽ cấp trên", "Engineering Drawing", m(SF, {"description": "Cây bản vẽ = cây BOM. VD: 6.5-1-3 (ống lò) thuộc 6.5-1 (nồi hơi)"})),
	("SB", "SB", "Thông số thiết kế", None, {}),
	("design_code", "Data", "Tiêu chuẩn", None, m(R, {"default": "ASME VIII Div.1"})),
	("design_pressure_bar", "Float", "Áp suất thiết kế (bar)", None, {}),
	("design_temp_c", "Float", "Nhiệt độ thiết kế (°C)", None, {}),
	("CB", "CB", "", None, {}),
	("mawp_bar", "Float", "MAWP (bar)", None, {}),
	("hydro_test_bar", "Float", "Áp suất thử thuỷ lực (bar)", None, {}),
	("corrosion_allowance_mm", "Float", "Lượng dư ăn mòn (mm)", None, {}),
	("SB", "SB", "File & phê duyệt", None, {}),
	("file", "Attach", "File bản vẽ", None, m(R)),
	("change_note", "Small Text", "Nội dung thay đổi so với Rev trước", None, {}),
	("CB", "CB", "", None, {}),
	("checked_by", "Link", "Người kiểm tra", "User", m(RO, NC)),
	("approved_by", "Link", "Người duyệt", "User", m(RO, NC)),
	("customer_approval", "Select", "Khách duyệt", "Không cần\nChờ khách duyệt\nKhách đã duyệt\nKhách từ chối", m(R, {"default": "Chờ khách duyệt"})),
	("customer_approval_ref", "Data", "Căn cứ khách duyệt (email / biên bản)", None, {}),
	("customer_approval_file", "Attach", "File khách duyệt", None, {}),
], permissions=perms(("ALDA Kỹ thuật", "rwc"), ("ALDA Trưởng KT", "rwcsxa"), *ALL_READ))

dt("Dossier Template Item", "ALDA Engineering", istable=True, fields=[
	("category", "Data", "Hạng mục hồ sơ", None, m(R, LV, {"columns": 3})),
	("source", "Select", "Nguồn tự động", "Thủ công\nBản vẽ đã duyệt\nITP\nMTC vật tư\nWPS\nWPQ thợ hàn\nNhật ký mối hàn\nPhiếu NDE\nPhiếu thử áp\nPhiếu kiểm kích thước\nNCR đã đóng\nĐối chiếu thông số", m(R, LV, {"columns": 3})),
	("required", "Check", "Bắt buộc", None, m(LV, {"default": "1", "columns": 1})),
	("description", "Small Text", "Mô tả", None, {}),
])

dt("Dossier Template", "ALDA Engineering", autoname="field:template_name", fields=[
	("template_name", "Data", "Tên mẫu", None, m(R, {"unique": 1})),
	("is_default", "Check", "Mặc định", None, {}),
	("items", "Table", "Hạng mục", "Dossier Template Item", m(R)),
], permissions=perms(("Quality Manager", "rwcd"), ("ALDA Trưởng KT", "rwc"), *ALL_READ))

dt("Project Dossier Item", "ALDA Engineering", istable=True, fields=[
	("category", "Data", "Hạng mục", None, m(R, LV, {"columns": 2})),
	("source", "Data", "Nguồn", None, m(RO, {"columns": 1})),
	("required", "Check", "Bắt buộc", None, m(LV, {"columns": 1})),
	("reference_doctype", "Link", "Loại chứng từ", "DocType", m(LV, {"columns": 1})),
	("reference_name", "Dynamic Link", "Chứng từ", "reference_doctype", m(LV, {"columns": 2})),
	("attachment", "Attach", "File (nếu thủ công)", None, {}),
	("status", "Select", "Trạng thái", "Thiếu\nĐã có\nĐã xác nhận", m(LV, {"default": "Thiếu", "columns": 1})),
	("verified_by", "Link", "Người xác nhận", "User", m(RO)),
	("note", "Data", "Ghi chú", None, {}),
])

dt("Project Dossier", "ALDA Engineering", autoname="field:project", title_field="project", fields=[
	("project", "Link", "Mã đơn", "Project", m(R, LV, {"unique": 1})),
	("template", "Link", "Mẫu hồ sơ", "Dossier Template", m(R)),
	("CB", "CB", "", None, {}),
	("completeness", "Percent", "Mức đầy đủ", None, m(RO, LV)),
	("status", "Select", "Trạng thái", "Đang lập\nĐủ hồ sơ\nĐã bàn giao", m(RO, LV, {"default": "Đang lập"})),
	("last_refreshed", "Datetime", "Cập nhật lúc", None, m(RO)),
	("SB", "SB", "Danh mục hồ sơ (MDR)", None, {}),
	("items", "Table", "Hồ sơ", "Project Dossier Item", {}),
], permissions=perms(("Quality Manager", "rwcd"), ("ALDA QC", "rwc"), ("ALDA Trưởng KT", "rw"), *ALL_READ))

dt("Spec Cross Check Item", "ALDA Engineering", istable=True, fields=[
	("parameter", "Data", "Thông số", None, m(R, LV, {"columns": 2, "description": "VD: Vật liệu vỏ bảo ôn, Công suất quạt hút"})),
	("value", "Data", "Giá trị ghi trong tài liệu", None, m(R, LV, {"columns": 2})),
	("unit", "Data", "Đơn vị", None, m(LV, {"columns": 1})),
	("source_document", "Data", "Tài liệu", None, m(R, LV, {"columns": 2, "description": "VD: HSMT ch.V, Bản vẽ 6.5-1 Rev0, Lý lịch nồi hơi"})),
	("is_agreed", "Check", "Giá trị chốt", None, m(LV, {"columns": 1})),
	("corrected", "Check", "Tài liệu đã sửa theo giá trị chốt", None, m(LV, {"columns": 1})),
	("verdict", "Data", "Đánh giá", None, m(RO, LV, {"columns": 1})),
])

dt("Spec Cross Check", "ALDA Engineering", submittable=True, autoname="SCC-.YYYY.-.####", title_field="title",
	search_fields="project,item_code", fields=[
	("title", "Data", "Tiêu đề", None, m(R, LV)),
	("project", "Link", "Mã đơn", "Project", m(R, LV, SF)),
	("item_code", "Link", "Sản phẩm", "Item", m(SF)),
	("CB", "CB", "", None, {}),
	("status", "Select", "Kết quả", "Chưa đối chiếu\nCó mâu thuẫn\nNhất quán", m(RO, LV, SF, NC, {"default": "Chưa đối chiếu"})),
	("conflict_count", "Int", "Số thông số mâu thuẫn", None, m(RO, LV, NC)),
	("SB", "SB", "Thông số theo từng tài liệu", None, {"description": "Mỗi dòng: một thông số như nó được ghi trong một tài liệu. Cùng thông số mà khác giá trị giữa các tài liệu = mâu thuẫn. Đánh dấu 'Giá trị chốt' cho bản đúng, rồi sửa các tài liệu còn lại."}),
	("items", "Table", "Thông số", "Spec Cross Check Item", m(R)),
	("SB", "SB", "Kết quả đối chiếu", None, {}),
	("conflicts", "Small Text", "Danh sách mâu thuẫn", None, m(RO, NC)),
	("approved_by", "Link", "Người duyệt", "User", m(RO, NC)),
], permissions=perms(("ALDA Kỹ thuật", "rwc"), ("ALDA Trưởng KT", "rwcsxa"), ("Quality Manager", "rwcs"), *ALL_READ))

# ───────────────────────────── ALDA Agent ─────────────────────────────
dt("Agent Profile", "ALDA Agent", autoname="field:agent_id", title_field="title", fields=[
	("agent_id", "Data", "Mã agent", None, m(R, LV, {"unique": 1, "description": "VD: material-agent"})),
	("title", "Data", "Tên hiển thị", None, m(R, LV)),
	("enabled", "Check", "Đang hoạt động", None, m(LV, {"default": "1"})),
	("CB", "CB", "", None, {}),
	("erp_user", "Link", "Tài khoản ERPNext của agent", "User", m(R, {"description": "Phải có role ALDA Agent, không có quyền Submit"})),
	("model", "Data", "Model AI", None, {"default": "claude-opus-5-5"}),
	("daily_budget_usd", "Currency", "Ngân sách / ngày (USD)", None, {"default": "5"}),
	("SB", "SB", "Vai trò & quyền", None, {}),
	("description", "Small Text", "Mục tiêu / phạm vi", None, m(R)),
	("allowed_tools", "Small Text", "Công cụ được dùng", None, m(R, {"description": "Mỗi dòng một tên tool của Agent Gateway"})),
	("allowed_actions", "Small Text", "Loại đề xuất được tạo", None, {"description": "Mỗi dòng một action_type"}),
	("schedule", "Select", "Chạy định kỳ", "Không\nHằng giờ\nHằng ngày\nHằng tuần", {"default": "Hằng ngày"}),
	("instructions", "Long Text", "Chỉ dẫn (system prompt)", None, {}),
	("created_via", "Select", "Nguồn tạo", "Cấu hình tay\nSoạn bằng AI", m(RO, {"default": "Cấu hình tay",
		"description": "Agent soạn bằng AI luôn ở trạng thái TẮT cho tới khi người có thẩm quyền bật."})),
	("source_request", "Small Text", "Mô tả gốc (khi soạn bằng AI)", None, m(RO)),
	("can_delegate_to", "Small Text", "Được giao việc cho agent (A2A)", None, {"description": "Mỗi dòng một mã agent. Trống = không được giao việc cho ai. Giao việc KHÔNG chuyển quyền: agent nhận chỉ dùng tool của chính nó."}),
], permissions=perms(("System Manager", "rwcd"), ("ALDA Giám đốc", "rw"), ("ALDA Agent", "r")))

dt("Agent Task", "ALDA Agent", autoname="AGT-.YYYY.-.#####", title_field="request_summary",
	search_fields="from_agent,to_agent,project,status", fields=[
	("from_agent", "Link", "Agent giao", "Agent Profile", m(R, LV, SF, RO)),
	("to_agent", "Link", "Agent nhận", "Agent Profile", m(R, LV, SF)),
	("status", "Select", "Trạng thái", "Mới\nĐang xử lý\nHoàn thành\nTừ chối\nLỗi", m(RO, LV, SF, {"default": "Mới"})),
	("CB", "CB", "", None, {}),
	("project", "Link", "Mã đơn", "Project", m(LV, SF)),
	("reference_doctype", "Link", "Liên quan đến", "DocType", {}),
	("reference_name", "Dynamic Link", "Chứng từ", "reference_doctype", {}),
	("SB", "SB", "Yêu cầu", None, {}),
	("request_summary", "Data", "Tóm tắt việc", None, m(R)),
	("request", "Small Text", "Nội dung giao việc", None, m(R)),
	("context", "Code", "Ngữ cảnh kèm theo (JSON)", None, m(RO, {"options": "JSON"})),
	("SB", "SB", "Kết quả", None, {}),
	("result", "Text", "Kết quả của agent nhận", None, m(RO)),
	("result_action", "Link", "Đề xuất sinh ra", "Agent Action", m(RO)),
	("completed_on", "Datetime", "Xong lúc", None, m(RO)),
	("SB", "SB", "Chuỗi giao việc", None, {"collapsible": 1}),
	("parent_task", "Link", "Việc cha", "Agent Task", m(RO)),
	("depth", "Int", "Độ sâu chuỗi", None, m(RO)),
	("chain", "Small Text", "Các agent trong chuỗi", None, m(RO)),
	("dedupe_key", "Data", "Khoá chống trùng", None, m(RO, {"search_index": 1})),
	("trace_id", "Data", "Trace ID", None, m(RO)),
], permissions=perms(("System Manager", "rwd"), ("ALDA Giám đốc", "r"), ("Quality Manager", "r"), ("ALDA Trưởng KT", "r"),
	("ALDA Agent", "r")))

dt("Agent Action", "ALDA Agent", autoname="AGA-.YYYY.-.#####", title_field="summary",
	search_fields="agent,project,status", fields=[
	("agent", "Link", "Agent", "Agent Profile", m(R, LV, SF)),
	("action_type", "Select", "Loại", "Cảnh báo\nĐề xuất\nTạo NCR nháp\nTạo đề nghị mua nháp\nTạo phiếu kiểm nháp\nCập nhật hồ sơ", m(R, LV, SF)),
	("severity", "Select", "Mức độ", "Thông tin\nCần xử lý\nNghiêm trọng", m(LV, SF, {"default": "Cần xử lý"})),
	("status", "Select", "Trạng thái", "Chờ duyệt\nĐã duyệt\nTừ chối\nĐã thực hiện\nLỗi\nĐã ghi nhận", m(RO, LV, SF, {"default": "Chờ duyệt"})),
	("CB", "CB", "", None, {}),
	("project", "Link", "Mã đơn", "Project", m(LV, SF)),
	("reference_doctype", "Link", "Liên quan đến", "DocType", {}),
	("reference_name", "Dynamic Link", "Chứng từ", "reference_doctype", {}),
	("dedupe_key", "Data", "Khoá chống trùng", None, m(RO, {"search_index": 1})),
	("SB", "SB", "Nội dung", None, {}),
	("summary", "Data", "Tóm tắt", None, m(R)),
	("details", "Text Editor", "Chi tiết & bằng chứng", None, {}),
	("proposed_payload", "Code", "Dữ liệu đề xuất (JSON)", None, m(RO, {"options": "JSON"})),
	("SB", "SB", "Duyệt", None, {}),
	("reviewed_by", "Link", "Người duyệt", "User", m(RO)),
	("reviewed_on", "Datetime", "Duyệt lúc", None, m(RO)),
	("review_note", "Small Text", "Ý kiến", None, {}),
	("CB", "CB", "", None, {}),
	("result_doctype", "Link", "Chứng từ tạo ra", "DocType", m(RO)),
	("result_name", "Dynamic Link", "Số chứng từ", "result_doctype", m(RO)),
	("error", "Small Text", "Lỗi", None, m(RO)),
	("SB", "SB", "Truy vết", None, {"collapsible": 1}),
	("trace_id", "Data", "Trace ID", None, m(RO)),
	("model", "Data", "Model", None, m(RO)),
	("tokens", "Int", "Tokens", None, m(RO)),
], permissions=perms(("System Manager", "rwd"), ("ALDA Giám đốc", "rw"), ("Quality Manager", "rw"),
	("ALDA Trưởng KT", "rw"), ("Purchase Manager", "rw"), ("Manufacturing Manager", "rw"), ("ALDA Agent", "r")))

dt("Knowledge Document", "ALDA Agent", autoname="KD-.#####", title_field="title", fields=[
	("title", "Data", "Tiêu đề", None, m(R, LV)),
	("category", "Select", "Loại", "Quy trình nội bộ\nHướng dẫn công việc\nTiêu chuẩn (trích dẫn được phép)\nBài học kinh nghiệm\nHồ sơ mẫu", m(R, LV, SF)),
	("access_level", "Select", "Phạm vi", "Nội bộ\nHạn chế", m(R, {"default": "Nội bộ", "description": "Hạn chế = không đưa vào kho tri thức của agent"})),
	("CB", "CB", "", None, {}),
	("standard_ref", "Data", "Tham chiếu tiêu chuẩn", None, {}),
	("file", "Attach", "File gốc", None, {}),
	("indexed_at", "Datetime", "Đã lập chỉ mục lúc", None, m(RO, NC)),
	("SB", "SB", "Nội dung", None, {}),
	("content", "Text Editor", "Nội dung", None, m(R)),
], permissions=perms(("Quality Manager", "rwcd"), ("ALDA Trưởng KT", "rwcd"), ("System Manager", "rwcd"), *ALL_READ))

# ───────────────────────────── Cấu hình ─────────────────────────────
dt("ALDA CIM Settings", "ALDA CIM", issingle=True, fields=[
	("SB", "SB", "Cổng chặn nghiệp vụ (bật = chặn cứng)", None, {}),
	("enforce_mtc", "Check", "Xuất vật tư áp lực phải có MTC đã chấp nhận", None, {"default": "1"}),
	("enforce_drawing", "Check", "BOM / Lệnh SX phải có bản vẽ đã duyệt, còn hiệu lực", None, {"default": "1"}),
	("enforce_itp", "Check", "Lệnh SX phải có ITP; điểm Hold phải được giải phóng", None, {"default": "1"}),
	("enforce_welding", "Check", "Công đoạn hàn phải có nhật ký mối hàn (WPS + thợ đủ điều kiện)", None, {"default": "1"}),
	("CB", "CB", "", None, {}),
	("enforce_final_qc", "Check", "Nhập kho thành phẩm phải có kiểm tra cuối (thử áp) đạt", None, {"default": "1"}),
	("enforce_dossier", "Check", "Giao hàng phải đủ hồ sơ và không còn NCR mở", None, {"default": "1"}),
	("enforce_approval", "Check", "Đơn bán / đơn mua phải do người có thẩm quyền xác nhận", None, {"default": "1"}),
	("enforce_hydro_pressure", "Check", "Phiếu thử áp phải ghi áp suất thử ≥ mức tối thiểu và thời gian giữ áp", None, {"default": "1"}),
	("SB", "SB", "Thử áp", None, {}),
	("hydro_min_factor", "Float", "Hệ số áp suất thử tối thiểu (× áp suất thiết kế)", None, {"default": "1.3", "description": "ASME VIII-1 UG-99(b): tối thiểu 1,3 × MAWP. Profile ALDA cam kết 1,5 × P thiết kế: đặt 1.5 nếu áp dụng chung."}),
	("CB", "CB", "", None, {}),
	("hydro_min_hold_min", "Int", "Thời gian giữ áp tối thiểu (phút)", None, {"default": "10", "description": "Theo quy trình thử áp nội bộ / yêu cầu của khách"}),
	("SB", "SB", "Ngưỡng & danh mục", None, {}),
	("po_director_threshold", "Currency", "Đơn mua từ mức này cần Giám đốc (VND)", None, {"default": "200000000"}),
	("finished_item_groups", "Small Text", "Nhóm hàng thành phẩm (bắt buộc bản vẽ)", None, {"default": "Thành phẩm ALDA", "description": "Mỗi dòng một nhóm"}),
	("mtc_item_groups", "Small Text", "Nhóm vật tư bắt buộc MTC", None, {"default": "Thép tấm\nThép hình\nVật tư hàn", "description": "Mỗi dòng một nhóm"}),
	("integration_users", "Small Text", "Tài khoản tích hợp (bridge) được miễn cổng duyệt đơn bán/mua", None, {"default": "alda-bridge@alda.local", "description": "Chứng từ do bridge đẩy sang đã được duyệt ở web ALDA. Các cổng kỹ thuật/QC vẫn áp dụng."}),
	("SB", "SB", "AI Agent", None, {}),
	("default_agent_model", "Data", "Model Claude mặc định cho agent", None, {"default": "claude-opus-5-5",
		"description": "Dùng khi Agent Profile không ghi model riêng. VD: claude-opus-5-5, claude-sonnet-5-5."}),
], permissions=perms(("System Manager", "rw"), ("ALDA Giám đốc", "rw"), ("Quality Manager", "r")))
