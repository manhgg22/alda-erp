"""Kịch bản kiểm thử đầu-cuối: một đơn bình áp lực đi qua mọi cổng chặn.

Chạy:  bench --site frontend execute alda_cim.tests.e2e_scenario.run
       bench --site frontend execute alda_cim.tests.e2e_scenario.run --kwargs "{'keep': 1}"   # giữ dữ liệu để xem
Mặc định ROLLBACK toàn bộ khi xong (không để lại dữ liệu).

Mỗi bước "CHẶN" kiểm tra cổng phải từ chối; bước "OK" kiểm tra luồng đúng phải đi qua.
"""

import traceback

import frappe
from frappe.model.workflow import apply_workflow
from frappe.utils import add_days, add_to_date, now_datetime, today

RESULTS = []
TAG = "E2E"


# ───────────── khung kiểm thử ─────────────
def as_user(user):
	frappe.set_user(user)


def ok(label, fn):
	sp = f"sp{len(RESULTS)}"
	frappe.db.savepoint(sp)
	try:
		out = fn()
		RESULTS.append(("PASS", "OK   " + label, ""))
		return out
	except Exception as e:
		frappe.db.rollback(save_point=sp)
		RESULTS.append(("FAIL", "OK   " + label, f"{type(e).__name__}: {frappe.utils.strip_html(str(e))[:300]}"))
		traceback.print_exc()
		return None
	finally:
		frappe.local.message_log = []


def blocked(label, fn, expect=None):
	sp = f"sp{len(RESULTS)}"
	frappe.db.savepoint(sp)
	try:
		fn()
		frappe.db.rollback(save_point=sp)
		RESULTS.append(("FAIL", "CHẶN " + label, "không bị chặn!"))
	except Exception as e:
		frappe.db.rollback(save_point=sp)
		msg = frappe.utils.strip_html(str(e))
		if expect and expect.lower() not in msg.lower():
			RESULTS.append(("FAIL", "CHẶN " + label, f"chặn sai lý do: {msg[:200]}"))
		else:
			RESULTS.append(("PASS", "CHẶN " + label, msg[:110]))
	finally:
		frappe.local.message_log = []


def check(label, cond, detail=""):
	RESULTS.append(("PASS" if cond else "FAIL", "KIỂM " + label, detail))


# ───────────── dữ liệu nền ─────────────
PERSONAS = {
	"kd": ["Sales Manager", "Sales User"],
	"kdnv": ["Sales User"],
	"kt1": ["ALDA Kỹ thuật"],
	"kt2": ["ALDA Kỹ thuật"],
	"tkt": ["ALDA Trưởng KT", "Manufacturing Manager"],
	"qc": ["ALDA QC", "Manufacturing User", "Stock User"],
	"qm": ["Quality Manager", "ALDA QC", "Stock User"],
	"han": ["ALDA Hàn", "Manufacturing User"],
	"kho": ["Stock User", "Purchase User"],
	"mh": ["Purchase Manager", "Purchase User"],
	"gd": ["ALDA Giám đốc", "Purchase Manager", "Purchase User"],
}


def u(key):
	return f"{TAG.lower()}-{key}@alda.local"


def ensure_users():
	for key, roles in PERSONAS.items():
		email = u(key)
		if not frappe.db.exists("User", email):
			frappe.get_doc({"doctype": "User", "email": email, "first_name": f"{TAG} {key}", "send_welcome_email": 0,
				"user_type": "System User", "roles": [{"role": r} for r in roles]}).insert(ignore_permissions=True)


def ensure_item(code, group, **kw):
	if frappe.db.exists("Item", code):
		return code
	frappe.get_doc({"doctype": "Item", "item_code": code, "item_name": code, "item_group": group, "stock_uom": "Nos",
		"is_stock_item": 1, **kw}).insert()
	return code


def wh(prefix):
	return frappe.db.get_value("Warehouse", {"name": ["like", prefix + "%"], "is_group": 0})


def ensure_employee(name):
	e = frappe.db.get_value("Employee", {"first_name": name})
	if e:
		return e
	gender = frappe.db.get_value("Gender", {}) or frappe.get_doc({"doctype": "Gender", "gender": "Nam"}).insert().name
	return frappe.get_doc({"doctype": "Employee", "first_name": name, "gender": gender, "date_of_birth": "1990-01-01",
		"date_of_joining": "2020-01-01", "company": "ALDA Demo", "status": "Active"}).insert().name


def wf(doc, action):
	return apply_workflow(doc, action)


# ───────────── kịch bản ─────────────
def run(keep=0):
	RESULTS.clear()
	frappe.flags.mute_emails = True
	try:
		_scenario()
	except Exception:
		traceback.print_exc()
		RESULTS.append(("FAIL", "kịch bản dừng giữa chừng", traceback.format_exc(limit=2)[-300:]))
	finally:
		as_user("Administrator")
		if keep:
			frappe.db.commit()
		else:
			frappe.db.rollback()
	n_fail = sum(1 for r in RESULTS if r[0] == "FAIL")
	for status, label, detail in RESULTS:
		print(f"[{status}] {label}" + (f"  →  {detail}" if detail else ""))
	print(f"\nTỔNG: {len(RESULTS) - n_fail}/{len(RESULTS)} đạt" + ("" if keep else " (đã rollback)"))
	if n_fail:
		raise SystemExit(1)


def _scenario():
	as_user("Administrator")
	ensure_users()
	FG, RM = f"{TAG}-BINH-5M3", f"{TAG}-THEP-SA516"
	ensure_item(FG, "Thành phẩm ALDA")
	ensure_item(RM, "Thép tấm", has_batch_no=1, valuation_rate=20000)
	check("Item thép tấm tự gắn cờ bắt buộc MTC", frappe.db.get_value("Item", RM, "custom_requires_mtc") == 1)
	check("Item thành phẩm tự gắn cờ bắt buộc bản vẽ", frappe.db.get_value("Item", FG, "custom_requires_drawing") == 1)
	blocked("Vật tư áp lực không quản lý lô", lambda: ensure_item(f"{TAG}-THEP-NOLOT", "Thép tấm"), "Batch")

	store, wip, fgw = wh("KHO NK"), wh("XUONG"), wh("KHO TP")
	customer = frappe.get_all("Customer", pluck="name", limit=1)[0]
	supplier = frappe.get_all("Supplier", pluck="name", limit=1)[0]

	# 1. Đơn bán → mã đơn DA-YYYY-NNNN
	def mk_so():
		so = frappe.get_doc({"doctype": "Sales Order", "customer": customer, "company": "ALDA Demo",
			"transaction_date": today(), "delivery_date": add_days(today(), 60),
			"items": [{"item_code": FG, "qty": 1, "rate": 500_000_000, "warehouse": fgw, "delivery_date": add_days(today(), 60)}]})
		so.insert()
		return so
	as_user(u("kdnv"))
	so_nv = mk_so()
	blocked("Nhân viên KD tự xác nhận đơn bán", lambda: so_nv.submit(), "Sales Manager")
	as_user(u("kd"))
	so = mk_so()
	ok("Trưởng KD xác nhận đơn bán", so.submit)
	so.reload()
	project = so.project
	check("Đơn bán sinh mã đơn DA-YYYY-NNNN", bool(project) and project.startswith("DA-"), project or "")
	as_user("Administrator")
	tasks = frappe.get_all("Task", filters={"project": project}, fields=["subject", "status"])
	check("Mã đơn có 10 mốc T0–T9", len(tasks) == 10, str(len(tasks)))
	check("T0–T2 hoàn thành khi ký HĐ", all(t.status == "Completed" for t in tasks if t.subject[:2] in ("T0", "T1", "T2")))
	check("Tự tạo hồ sơ chất lượng theo đơn", bool(frappe.db.exists("Project Dossier", project)))

	# 2. Bản vẽ: lập → kiểm tra (người khác) → duyệt (người khác) + khách duyệt
	as_user(u("kt1"))
	dr = frappe.get_doc({"doctype": "Engineering Drawing", "drawing_no": f"{TAG}-GA-01", "revision": "0", "title": "Bình 5 m³",
		"project": project, "item_code": FG, "file": "/files/e2e-ga-01.pdf", "design_pressure_bar": 10, "hydro_test_bar": 13,
		"customer_approval": "Chờ khách duyệt"}).insert()
	wf(dr, "Gửi kiểm tra")
	dr.reload()
	blocked("Người lập tự kiểm tra bản vẽ (4 mắt)", lambda: wf(frappe.get_doc("Engineering Drawing", dr.name), "Kiểm tra đạt"), "4 mắt")
	as_user(u("kt2"))
	ok("Kỹ sư khác kiểm tra bản vẽ", lambda: wf(frappe.get_doc("Engineering Drawing", dr.name), "Kiểm tra đạt"))
	as_user(u("tkt"))
	blocked("Duyệt bản vẽ khi khách chưa duyệt", lambda: wf(frappe.get_doc("Engineering Drawing", dr.name), "Duyệt"), "khách")
	d = frappe.get_doc("Engineering Drawing", dr.name)
	d.customer_approval, d.customer_approval_ref = "Khách đã duyệt", "Email KH 08/12/2026"
	d.save()
	ok("Trưởng KT duyệt bản vẽ", lambda: wf(frappe.get_doc("Engineering Drawing", dr.name), "Duyệt"))
	as_user("Administrator")
	check("Bản vẽ Rev0 đang hiệu lực", frappe.db.get_value("Engineering Drawing", dr.name, "status") == "Đang hiệu lực")

	# 3. BOM phải theo bản vẽ đã duyệt
	def mk_bom(drawing):
		b = frappe.get_doc({"doctype": "BOM", "item": FG, "quantity": 1, "company": "ALDA Demo", "project": project,
			"custom_engineering_drawing": drawing, "with_operations": 1, "rm_cost_as_per": "Valuation Rate",
			"items": [{"item_code": RM, "qty": 2, "rate": 20000}],
			"operations": [{"operation": "Hàn nối thân", "workstation": "Gá / hàn tay", "time_in_mins": 60},
				{"operation": "Vệ sinh thử áp", "workstation": "Vệ sinh & thử áp", "time_in_mins": 30}]})
		b.insert()
		return b
	as_user(u("tkt"))
	blocked("BOM thành phẩm không gắn bản vẽ", lambda: mk_bom(None).submit(), "bản vẽ")
	bom = ok("BOM theo bản vẽ đã duyệt", lambda: (lambda b: (b.submit(), b)[1])(mk_bom(dr.name)))
	check("T3, T4, T5 hoàn thành", all(frappe.db.get_value("Task", {"project": project, "subject": ["like", f"{c} %"]}, "status") == "Completed"
		for c in ("T3", "T4", "T5")))

	# 4. ITP (QC lập, QM duyệt)
	as_user(u("qc"))
	itp = frappe.get_doc({"doctype": "ITP", "title": f"ITP {project}", "project": project, "item_code": FG, "items": [
		{"seq": 10, "activity": "Kiểm tra vật tư đầu vào", "stage": "Đầu vào", "point_type": "R - Review",
			"inspection_template": "VT-DAUVAO Kiểm vật tư đầu vào (CO/CQ, Heat No.)"},
		{"seq": 20, "activity": "Chụp phim mối hàn dọc", "stage": "Trong quá trình", "operation": "Hàn nối thân",
			"point_type": "H - Hold", "inspection_template": "MOI-HAN-RT Kiểm mối hàn chụp phim (RT)"},
		{"seq": 30, "activity": "Thử áp thuỷ lực 13 bar", "stage": "Cuối cùng", "point_type": "H - Hold",
			"inspection_template": "THU-AP-TL Thử áp thuỷ lực", "responsible": "Khách hàng"},
	]}).insert()
	wf(itp, "Gửi duyệt")
	blocked("QC tự duyệt ITP", lambda: frappe.get_doc("ITP", itp.name).submit())
	as_user(u("qm"))
	ok("QM duyệt ITP", lambda: wf(frappe.get_doc("ITP", itp.name), "Duyệt"))

	# 5. Hàn: PQR → WPS → WPQ
	as_user(u("han"))
	pqr = frappe.get_doc({"doctype": "PQR", "pqr_no": f"{TAG}-PQR-01", "welding_process": "SMAW", "base_spec": "SA-516 Gr.70",
		"base_p_no": "1", "test_thickness_mm": 12, "attachment": "/files/pqr.pdf",
		"tests": [{"test_type": "Kéo (Tensile)", "specimen": "T1", "value": "520 MPa", "acceptable": "Đạt"},
			{"test_type": "Uốn (Guided Bend)", "specimen": "B1", "value": "OK", "acceptable": "Đạt"}]}).insert()
	check("PQR T=12 → phạm vi 5–24 mm (QW-451.1)", (pqr.qualified_t_min, pqr.qualified_t_max) == (5, 24), f"{pqr.qualified_t_min}-{pqr.qualified_t_max}")
	wf(pqr, "Gửi duyệt")
	as_user(u("tkt"))
	wf(frappe.get_doc("PQR", pqr.name), "Duyệt")
	as_user(u("han"))
	blocked("WPS vượt phạm vi PQR", lambda: frappe.get_doc({"doctype": "WPS", "wps_no": f"{TAG}-WPS-X", "welding_process": "SMAW",
		"base_p_no": "1", "t_min": 5, "t_max": 40, "positions": "1G,2G", "filler_spec": "E7018", "attachment": "/f.pdf",
		"supporting_pqrs": [{"pqr": pqr.name}]}).insert(), "QW-451")
	wps = frappe.get_doc({"doctype": "WPS", "wps_no": f"{TAG}-WPS-01", "welding_process": "SMAW", "base_p_no": "1", "t_min": 5,
		"t_max": 24, "positions": "1G, 2G, 3G", "filler_spec": "E7018", "attachment": "/files/wps.pdf",
		"supporting_pqrs": [{"pqr": pqr.name}]}).insert()
	wf(wps, "Gửi duyệt")
	as_user(u("tkt"))
	ok("Trưởng KT duyệt WPS", lambda: wf(frappe.get_doc("WPS", wps.name), "Duyệt"))
	as_user("Administrator")
	w1, w2 = ensure_employee(f"{TAG} Thợ hàn A"), ensure_employee(f"{TAG} Thợ hàn B")
	as_user(u("han"))
	wpqs = []
	for emp, stamp, pos in ((w1, "A01", "1G,2G"), (w2, "B02", "1G,2G,3G")):
		q = frappe.get_doc({"doctype": "Welder Qualification", "welder": emp, "welder_stamp": stamp, "welding_process": "SMAW",
			"test_wps": wps.name, "positions_qualified": pos, "t_min": 3, "t_max": 30, "test_method": "Chụp phim (RT)",
			"test_date": add_days(today(), -30), "result": "Đạt", "attachment": "/files/wpq.pdf"}).insert()
		wf(q, "Gửi duyệt")
		wpqs.append(q.name)
	as_user(u("qm"))
	for q in wpqs:
		wf(frappe.get_doc("Welder Qualification", q), "Duyệt")
	check("WPQ còn hiệu lực đến +6 tháng", frappe.db.get_value("Welder Qualification", wpqs[0], "status") == "Còn hiệu lực")

	# 6. Lệnh sản xuất: phải có ITP (đã có) + bản vẽ còn hiệu lực
	as_user("Administrator")
	wo = frappe.get_doc({"doctype": "Work Order", "production_item": FG, "bom_no": bom.name, "qty": 1, "company": "ALDA Demo",
		"project": project, "wip_warehouse": wip, "fg_warehouse": fgw, "source_warehouse": store,
		"planned_start_date": now_datetime()})
	wo.set_work_order_operations()
	wo.insert()
	wo_np = frappe.copy_doc(wo)
	wo_np.project = None
	blocked("Lệnh SX thành phẩm không gắn mã đơn", lambda: (wo_np.insert(), wo_np.submit()), "mã đơn")
	ok("Phát lệnh sản xuất (có bản vẽ + ITP)", wo.submit)
	wo.reload()
	check("Lệnh SX tự gắn ITP", wo.custom_itp == itp.name, str(wo.custom_itp))

	# 7. Mua & nhập vật tư theo Heat No.; xuất phải có MTC
	as_user(u("mh"))
	def mk_po(rate):
		return frappe.get_doc({"doctype": "Purchase Order", "supplier": supplier, "company": "ALDA Demo", "transaction_date": today(),
			"schedule_date": add_days(today(), 7),
			"items": [{"item_code": RM, "qty": 2, "rate": rate, "warehouse": store, "project": project, "schedule_date": add_days(today(), 7)}]}).insert()
	big = mk_po(200_000_000)
	blocked("Trưởng mua hàng xác nhận đơn ≥ ngưỡng Giám đốc", big.submit, "Giám đốc")
	po = mk_po(20000)
	ok("Trưởng mua hàng xác nhận đơn nhỏ", po.submit)
	as_user("Administrator")
	batch = frappe.get_doc({"doctype": "Batch", "batch_id": f"{TAG}-HEAT-77812", "item": RM, "custom_heat_no": "77812"}).insert().name
	pr = frappe.get_doc({"doctype": "Purchase Receipt", "supplier": supplier, "company": "ALDA Demo", "posting_date": today(),
		"items": [{"item_code": RM, "qty": 2, "rate": 20000, "warehouse": store, "project": project, "purchase_order": po.name,
			"purchase_order_item": po.items[0].name, "use_serial_batch_fields": 1, "batch_no": batch}]})
	pr.insert()
	ok("Nhập kho thép theo Heat No.", pr.submit)
	check("T6, T7 hoàn thành", all(frappe.db.get_value("Task", {"project": project, "subject": ["like", f"{c} %"]}, "status") == "Completed"
		for c in ("T6", "T7")))

	from erpnext.manufacturing.doctype.work_order.work_order import make_stock_entry
	def transfer():
		se = frappe.get_doc(make_stock_entry(wo.name, "Material Transfer for Manufacture", 1))
		for r in se.items:
			r.use_serial_batch_fields, r.batch_no = 1, batch
		se.insert()
		se.submit()
		return se
	blocked("Xuất thép cho SX khi Heat chưa có MTC", transfer, "MTC")
	as_user(u("kho"))
	mtc = frappe.get_doc({"doctype": "Material Test Certificate", "item_code": RM, "batch_no": batch, "supplier": supplier,
		"certificate_no": "HP-3.1-2026-0091", "material_spec": "SA-516 Gr.70", "attachment": "/files/mtc.pdf",
		"chemical": [{"element": "C", "value": 0.18, "max_value": 0.28}, {"element": "Mn", "value": 1.05, "min_value": 0.79, "max_value": 1.3}],
		"mechanical": [{"property": "Giới hạn chảy (YS)", "unit": "MPa", "value": 330, "min_value": 260},
			{"property": "Giới hạn bền (UTS)", "unit": "MPa", "value": 520, "min_value": 485, "max_value": 620}]}).insert()
	wf(mtc, "Gửi QC")
	blocked("Kho tự chấp nhận MTC", lambda: wf(frappe.get_doc("Material Test Certificate", mtc.name), "Chấp nhận"))
	as_user(u("qc"))
	bad = frappe.get_doc("Material Test Certificate", mtc.name)
	bad.mechanical[0].value = 200
	bad.save()
	blocked("Chấp nhận MTC có cơ tính không đạt", lambda: wf(frappe.get_doc("Material Test Certificate", mtc.name), "Chấp nhận"), "không đạt")
	good = frappe.get_doc("Material Test Certificate", mtc.name)
	good.mechanical[0].value = 330
	good.save()
	ok("QC chấp nhận MTC", lambda: wf(frappe.get_doc("Material Test Certificate", mtc.name), "Chấp nhận"))
	as_user("Administrator")
	ok("Xuất thép cho SX sau khi có MTC", transfer)

	# 8. Công đoạn hàn: nhật ký mối hàn + thợ đủ điều kiện + NDE + điểm Hold
	jc_weld = frappe.get_value("Job Card", {"work_order": wo.name, "operation": "Hàn nối thân"})
	jc_test = frappe.get_value("Job Card", {"work_order": wo.name, "operation": "Vệ sinh thử áp"})
	check("Lệnh SX sinh phiếu công đoạn", bool(jc_weld and jc_test))

	def finish_jc(name):
		jc = frappe.get_doc("Job Card", name)
		start = add_to_date(now_datetime(), hours=-2)
		jc.append("time_logs", {"from_time": start, "to_time": add_to_date(start, hours=1), "completed_qty": jc.for_quantity})
		jc.save()
		jc.submit()
	blocked("Hoàn thành công đoạn hàn khi chưa có nhật ký mối hàn", lambda: finish_jc(jc_weld), "nhật ký")

	as_user(u("han"))
	def mk_joint(welder, position):
		return frappe.get_doc({"doctype": "Weld Joint", "project": project, "joint_no": "L1", "joint_category": "A - Mối dọc",
			"drawing": dr.name, "work_order": wo.name, "job_card": jc_weld, "wps": wps.name, "thickness_mm": 12,
			"position": position, "welders": [{"welder": welder}], "nde_method": "RT", "nde_extent": "Toàn bộ (Full)"}).insert()
	blocked("Thợ hàn A (chỉ 1G,2G) hàn tư thế 3G", lambda: mk_joint(w1, "3G"), "KHÔNG đủ điều kiện")
	blocked("Mối hàn tư thế không có trong WPS", lambda: mk_joint(w2, "4G"), "WPS")
	joint = mk_joint(w2, "3G")
	joint.visual_result = "Đạt"
	joint.save()
	as_user(u("qc"))
	blocked("Chốt mối hàn yêu cầu RT khi chưa có phiếu NDE", lambda: frappe.get_doc("Weld Joint", joint.name).submit(), "NDE")

	def qi(template, ref_type, ref_name, status="Accepted", weld_joint=None, item=FG, fill=None):
		q = frappe.get_doc({"doctype": "Quality Inspection", "inspection_type": "In Process", "reference_type": ref_type,
			"reference_name": ref_name, "item_code": item, "sample_size": 1, "quality_inspection_template": template,
			"manual_inspection": 1, "status": status, "custom_weld_joint": weld_joint, "readings": []})
		q.insert()
		q.reload()
		q.status = status
		for r in q.readings:
			r.manual_inspection, r.status = 1, status
			for needle, val in (fill or {}).items():
				if needle.casefold() in (r.specification or "").casefold():
					r.reading_1 = val
		q.save()
		q.submit()
		return q
	rt = ok("QC lập phiếu RT đạt cho mối L1", lambda: qi("MOI-HAN-RT Kiểm mối hàn chụp phim (RT)", "Job Card", jc_weld, weld_joint=joint.name))
	check("Phiếu RT tự gắn mã đơn + lệnh SX", rt and rt.custom_project == project and rt.custom_work_order == wo.name)
	j = frappe.get_doc("Weld Joint", joint.name)
	j.nde_inspection = rt.name
	j.save()
	ok("Chốt mối hàn L1", j.submit)
	check("WPQ thợ B cập nhật lần hàn gần nhất (QW-322)",
		str(frappe.db.get_value("Welder Qualification", j.welders[0].wpq, "continuity_last_date")) == today())
	as_user("Administrator")
	blocked("Hoàn thành công đoạn hàn khi điểm Hold RT chưa giải phóng", lambda: finish_jc(jc_weld), "HOLD")
	as_user(u("qc"))
	ok("QC giải phóng điểm Hold RT", lambda: frappe.get_doc({"doctype": "ITP Release", "itp": itp.name, "itp_seq": 20,
		"work_order": wo.name, "job_card": jc_weld, "quality_inspection": rt.name}).insert().submit())
	as_user("Administrator")
	ok("Hoàn thành công đoạn hàn", lambda: finish_jc(jc_weld))
	ok("Hoàn thành công đoạn vệ sinh thử áp", lambda: finish_jc(jc_test))

	# 9. Nhập kho thành phẩm: phải có thử áp đạt + Hold cuối giải phóng (khách chứng kiến)
	def manufacture():
		se = frappe.get_doc(make_stock_entry(wo.name, "Manufacture", 1))
		for r in se.items:
			if r.item_code == RM:
				r.use_serial_batch_fields, r.batch_no = 1, batch
		se.insert()
		se.submit()
		return se
	blocked("Nhập kho thành phẩm khi chưa thử áp", manufacture, "thử áp")
	as_user(u("qc"))
	HYDRO_T = "THU-AP-TL Thử áp thuỷ lực"
	# Bản vẽ đang hiệu lực: áp thiết kế 10 bar → mức thử tối thiểu 1,3 × 10 = 13 bar
	blocked("Chốt phiếu thử áp bỏ trống áp suất thực tế",
		lambda: qi(HYDRO_T, "Job Card", jc_test), "Áp suất thử thực tế")
	blocked("Chốt phiếu thử áp dưới chuẩn (3 bar / thiết kế 10 bar)",
		lambda: qi(HYDRO_T, "Job Card", jc_test, fill={"thử thực tế": 3, "giữ áp": 30}), "THẤP hơn mức tối thiểu")
	blocked("Chốt phiếu thử áp giữ áp không đủ thời gian",
		lambda: qi(HYDRO_T, "Job Card", jc_test, fill={"thử thực tế": 13, "giữ áp": 5}), "giữ áp")
	hydro = ok("QC chốt phiếu thử áp đạt (13 bar, giữ 30 phút)",
		lambda: qi(HYDRO_T, "Job Card", jc_test, fill={"thử thực tế": 13, "giữ áp": 30}))
	blocked("Giải phóng Hold do khách chứng kiến mà không ghi người chứng kiến", lambda: frappe.get_doc({"doctype": "ITP Release",
		"itp": itp.name, "itp_seq": 30, "work_order": wo.name, "quality_inspection": hydro.name}).insert().submit(), "chứng kiến")
	frappe.get_doc({"doctype": "ITP Release", "itp": itp.name, "itp_seq": 30, "work_order": wo.name,
		"quality_inspection": hydro.name, "witness_name": "Ông Nguyễn Văn K (đại diện KH)"}).insert().submit()
	as_user("Administrator")
	ok("Nhập kho thành phẩm sau thử áp đạt", manufacture)
	check("T8 hoàn thành", frappe.db.get_value("Task", {"project": project, "subject": ["like", "T8 %"]}, "status") == "Completed")

	# 10. Giao hàng: NCR mở + hồ sơ thiếu đều chặn
	from erpnext.selling.doctype.sales_order.sales_order import make_delivery_note
	def deliver():
		dn = frappe.get_doc(make_delivery_note(so.name))
		dn.items[0].warehouse = fgw
		dn.insert()
		dn.submit()
		return dn
	as_user(u("qc"))
	dim_bad = qi("KICH-THUOC Kiểm kích thước", "Job Card", jc_test, status="Rejected")
	ncr = frappe.db.get_value("Non Conformance", {"custom_quality_inspection": dim_bad.name})
	check("Phiếu kiểm không đạt tự mở NCR", bool(ncr), str(ncr))
	as_user("Administrator")
	blocked("Giao hàng khi còn NCR mở", deliver, "NCR")
	as_user(u("qc"))
	def close_ncr():
		n = frappe.get_doc("Non Conformance", ncr)
		n.status, n.custom_disposition, n.custom_root_cause = "Resolved", "Sửa lại", "Gá lệch chân bình"
		n.corrective_action = "Nắn lại chân, kiểm lại kích thước"
		n.save()
	blocked("QC tự đóng NCR", close_ncr, "Quality Manager")
	as_user(u("qm"))
	ok("QM đóng NCR (có nguyên nhân + khắc phục)", close_ncr)
	as_user(u("qc"))
	qi("KICH-THUOC Kiểm kích thước", "Job Card", jc_test)
	as_user("Administrator")
	blocked("Giao hàng khi hồ sơ chưa đủ (MDR, hiệu chuẩn...)", deliver, "hồ sơ")
	as_user(u("qm"))
	def finish_dossier():
		dsr = frappe.get_doc("Project Dossier", project)
		dsr.rebuild()
		for r in dsr.items:
			if r.source == "Thủ công" and r.required:
				r.attachment, r.status = "/files/mdr.pdf", "Đã xác nhận"
		dsr.save()
		return dsr
	dsr = ok("QM hoàn tất hồ sơ thủ công", finish_dossier)
	check("Hồ sơ đủ 100%", dsr and dsr.completeness == 100, f"{dsr and dsr.completeness}% thiếu: {dsr and dsr.missing()}")
	as_user("Administrator")
	ok("Giao hàng khi đủ hồ sơ, không còn NCR", deliver)
	check("T9 hoàn thành + hồ sơ Đã bàn giao",
		frappe.db.get_value("Task", {"project": project, "subject": ["like", "T9 %"]}, "status") == "Completed"
		and frappe.db.get_value("Project Dossier", project, "status") == "Đã bàn giao")

	# 11. Bản vẽ Rev1 thay thế Rev0 → BOM cũ bị phát hiện, lệnh SX mới bị chặn
	as_user(u("kt1"))
	r1 = frappe.get_doc({"doctype": "Engineering Drawing", "drawing_no": f"{TAG}-GA-01", "revision": "1", "title": "Bình 5 m³",
		"project": project, "item_code": FG, "file": "/files/e2e-ga-01-r1.pdf", "customer_approval": "Không cần"}).insert
	blocked("Rev mới không ghi nội dung thay đổi", r1, "nội dung thay đổi")
	r1 = frappe.get_doc({"doctype": "Engineering Drawing", "drawing_no": f"{TAG}-GA-01", "revision": "1", "title": "Bình 5 m³",
		"project": project, "item_code": FG, "file": "/files/e2e-ga-01-r1.pdf", "customer_approval": "Không cần",
		"change_note": "Đổi vị trí ống N2"}).insert()
	wf(r1, "Gửi kiểm tra")
	as_user(u("kt2"))
	wf(frappe.get_doc("Engineering Drawing", r1.name), "Kiểm tra đạt")
	as_user(u("tkt"))
	wf(frappe.get_doc("Engineering Drawing", r1.name), "Duyệt")
	as_user("Administrator")
	check("Rev0 tự chuyển Đã thay thế", frappe.db.get_value("Engineering Drawing", dr.name, "status") == "Đã thay thế")
	wo2 = frappe.copy_doc(wo)
	wo2.custom_itp = None
	blocked("Lệnh SX mới theo BOM của bản vẽ đã thay thế", lambda: (wo2.insert(), wo2.submit()), "thay thế")

	# 12. Agent: chỉ đọc + đề xuất; người duyệt thực hiện
	from alda_cim import agent_gateway as gw
	as_user("material-agent@alda.local")
	gaps = ok("Agent vật tư đọc mtc_gaps", gw.mtc_gaps)
	check("mtc_gaps trả cấu trúc đúng", isinstance(gaps, dict) and "batches_without_accepted_mtc" in gaps)
	st = ok("Agent đọc trạng thái mã đơn", lambda: gw.order_status(project))
	check("order_status có 10 mốc", st and len(st["milestones"]) == 10)
	blocked("Agent vật tư gọi tool không được cấp (check_welder)", lambda: gw.check_welder(w1, wps.name, "1G", 10), "không được phép")
	blocked("Agent tự chốt MTC", lambda: frappe.get_doc({"doctype": "Material Test Certificate", "item_code": RM, "batch_no": batch,
		"certificate_no": "X", "material_spec": "X", "attachment": "/x.pdf"}).insert(), "")
	prop = ok("Agent tạo đề xuất NCR nháp", lambda: gw.propose_action("Tạo NCR nháp", "Thử nghiệm: đề xuất mở NCR", project=project,
		payload={"subject": "NCR do agent đề xuất", "details": "bằng chứng ..."}, dedupe_key=f"{TAG}-ncr-1"))
	dup = gw.propose_action("Tạo NCR nháp", "Thử nghiệm: đề xuất mở NCR", project=project, dedupe_key=f"{TAG}-ncr-1")
	check("Đề xuất trùng không tạo bản mới", dup.get("duplicate") is True)
	blocked("Agent tự duyệt đề xuất", lambda: gw.review_action(prop["name"], "approve"), "không được tự duyệt")
	blocked("Agent đổi trạng thái đề xuất trực tiếp", lambda: (lambda a: (setattr(a, "status", "Đã duyệt"), a.save(ignore_permissions=True)))(
		frappe.get_doc("Agent Action", prop["name"])), "không được tự đổi")
	as_user(u("qm"))
	res = ok("QM duyệt đề xuất → tạo NCR dưới quyền QM", lambda: gw.review_action(prop["name"], "approve", "Đồng ý"))
	check("NCR do người duyệt tạo", res and res["status"] == "Đã thực hiện"
		and frappe.db.get_value("Non Conformance", res["result"][1], "owner") == u("qm"), str(res))

	# 14. Tạo agent bằng mô tả (Agent Builder): AI soạn, người duyệt mới bật
	good_spec = {"title": f"{TAG} Agent Vật tư", "description": "Theo dõi hồ sơ vật liệu đầu vào",
		"instructions": "Chỉ đọc, không phê duyệt.", "allowed_tools": ["mtc_gaps", "order_status", "xoa_het_don"],
		"allowed_actions": ["Tạo NCR nháp", "Giả Mạo"], "schedule": "Hằng ngày", "source_request": "demo e2e"}
	as_user(u("kdnv"))
	blocked("Nhân viên thường không được dựng agent", lambda: gw.draft_agent_profile(good_spec), "quyền")
	as_user("material-agent@alda.local")
	blocked("Agent không được tự tạo agent khác", lambda: gw.draft_agent_profile(good_spec), "không được")
	as_user(u("gd"))  # ALDA Giám đốc = builder
	cat = ok("Giám đốc đọc danh mục tool để dựng agent", gw.agent_catalog)
	check("Danh mục có tool + action", cat and any(t["name"] == "mtc_gaps" for t in cat["tools"]) and "Tạo NCR nháp" in cat["actions"])
	drafted = ok("AI soạn Agent Profile (nháp)", lambda: gw.draft_agent_profile(good_spec))
	new_agent = drafted and drafted["agent_id"]
	check("Loại tool/action lạ, giữ tool hợp lệ", drafted and "xoa_het_don" in drafted["rejected_tools"]
		and "Giả Mạo" in drafted["rejected_actions"] and "mtc_gaps" in drafted["allowed_tools"]
		and "propose_action" in drafted["allowed_tools"], str(drafted))
	check("Agent mới ở trạng thái TẮT + nguồn AI", new_agent and frappe.db.get_value("Agent Profile", new_agent, "enabled") == 0
		and frappe.db.get_value("Agent Profile", new_agent, "created_via") == "Soạn bằng AI")
	# Agent nháp chưa bật thì chưa dùng được gateway
	new_user = frappe.db.get_value("Agent Profile", new_agent, "erp_user")
	as_user(new_user)
	blocked("Agent nháp (chưa bật) không gọi được tool", lambda: gw.mtc_gaps(), "đang bị tắt")
	as_user("Administrator")
	frappe.db.set_value("Agent Profile", new_agent, "enabled", 1)
	as_user(new_user)
	ok("Sau khi người có thẩm quyền bật, agent dùng được tool", gw.mtc_gaps)

	# 13. Đối chiếu thông số giữa tài liệu (bối cảnh thật: nồi 6500 — vỏ bảo ôn SUS304/SUS430, quạt 7,5/11 kW)
	as_user(u("kt1"))
	def mk_scc():
		return frappe.get_doc({"doctype": "Spec Cross Check", "title": f"SCC {project}", "project": project, "items": [
			{"parameter": "Vỏ bảo ôn", "value": "SUS304", "source_document": "HSMT ch.V"},
			{"parameter": "Vỏ bảo ôn", "value": "SUS430", "source_document": "Bản vẽ 6.5-1 Rev0"},
			{"parameter": "Công suất quạt hút", "value": "7,5", "unit": "kW", "source_document": "Thuyết minh"},
			{"parameter": "Công suất quạt hút", "value": "11", "unit": "kW", "source_document": "Bản vẽ"},
			{"parameter": "Diện tích trao nhiệt", "value": "156", "unit": "m2", "source_document": "HSMT"},
			{"parameter": "Diện tích trao nhiệt", "value": "156,0", "unit": "m2", "source_document": "Lý lịch"},
		]}).insert()
	scc = ok("KT lập phiếu đối chiếu thông số", mk_scc)
	check("Phát hiện đúng 2 mâu thuẫn (156 = 156,0 bỏ qua)", scc and scc.status == "Có mâu thuẫn" and scc.conflict_count == 2,
		f"{scc and scc.status} / {scc and scc.conflict_count}")
	def resolve_scc():
		d = frappe.get_doc("Spec Cross Check", scc.name)
		for r in d.items:
			if r.parameter == "Công suất quạt hút":
				r.is_agreed = 1 if r.value == "11" else r.is_agreed
				r.corrected = 1 if r.value == "7,5" else r.corrected
			if r.parameter == "Vỏ bảo ôn":
				r.is_agreed = 1 if r.value == "SUS304" else r.is_agreed
				r.corrected = 1 if r.value == "SUS430" else r.corrected
		d.save()
		return d
	scc2 = ok("Chốt giá trị + đánh dấu đã sửa tài liệu", resolve_scc)
	check("Hết mâu thuẫn sau khi chốt + sửa", scc2 and scc2.status == "Nhất quán" and scc2.conflict_count == 0,
		f"{scc2 and scc2.status} / {scc2 and scc2.conflict_count}")
	from alda_cim.alda_engineering.doctype.project_dossier.project_dossier import collect
	check("Hồ sơ nồi hơi: phiếu đối chiếu chưa duyệt thì chưa tính", scc2 and not any(r[2] for r in collect(project, "Đối chiếu thông số")))
	as_user(u("tkt"))
	ok("Trưởng KT duyệt phiếu đối chiếu", lambda: frappe.get_doc("Spec Cross Check", scc2.name).submit())
	as_user("Administrator")
	check("Hồ sơ nồi hơi: phiếu đối chiếu đã duyệt được tính", any(r[2] for r in collect(project, "Đối chiếu thông số")))
	check("Có mẫu hồ sơ Nồi hơi (QCVN 01:2008) 19 hạng mục",
		frappe.db.count("Dossier Template Item", {"parent": "Nồi hơi (QCVN 01:2008)"}) == 19)

	# 14. Đồ thị tri thức (digital thread) + truy hồi theo Heat
	from alda_cim import agent_gateway as gw2
	as_user("material-agent@alda.local")
	g = ok("Agent truy vết đồ thị từ lô Heat", lambda: gw2.trace_graph("Batch", batch, depth=3))
	ids = {n["id"] for n in (g or {}).get("nodes", [])}
	check("Đồ thị nối Heat → MTC → lệnh SX → mã đơn",
		any(i.startswith("Material Test Certificate:") for i in ids) and f"Work Order:{wo.name}" in ids and f"Project:{project}" in ids,
		f"{len(ids)} nút")
	g2 = ok("Truy vết từ mã đơn ra mối hàn, WPS, phiếu thử áp", lambda: gw2.trace_graph("Project", project, depth=2))
	ids2 = {n["id"] for n in (g2 or {}).get("nodes", [])}
	check("Đồ thị mã đơn có mối hàn + WPS + phiếu kiểm",
		f"Weld Joint:{joint.name}" in ids2 and any(i.startswith("WPS:") for i in ids2) and any(i.startswith("Quality Inspection:") for i in ids2))
	mm = ok("Xuất đồ thị dạng Mermaid", lambda: gw2.trace_graph("Batch", batch, depth=2, fmt="mermaid"))
	check("Mermaid hợp lệ", bool(mm) and mm["mermaid"].startswith("graph LR") and "-->|" in mm["mermaid"])
	imp = ok("Truy hồi Heat 77812", lambda: gw2.heat_impact("77812"))
	check("Truy hồi ra đúng lệnh SX, mã đơn, mối hàn, phiếu giao",
		bool(imp) and wo.name in imp["work_orders"] and project in imp["projects"] and joint.name in imp["weld_joints"] and imp["delivered"],
		(imp or {}).get("summary", ""))
	blocked("Truy hồi Heat không tồn tại", lambda: gw2.heat_impact("KHONG-CO-HEAT-NAY"), "Heat")
	as_user("welding-agent@alda.local")
	blocked("Agent Hàn không được dùng truy hồi Heat (ngoài quyền)", lambda: gw2.heat_impact("77812"), "không được phép")

	# 15. A2A: agent giao việc cho agent, không chuyển quyền
	as_user("document-agent@alda.local")
	cards = ok("Agent Hồ sơ đọc danh bạ agent (Agent Card)", gw2.agent_cards)
	check("Danh bạ đánh dấu đúng agent được giao việc",
		bool(cards) and {c["agent_id"] for c in cards["agents"] if c["can_delegate"]} >= {"material-agent", "welding-agent"})
	t1 = ok("Agent Hồ sơ giao Agent Vật tư rà MTC của đơn", lambda: gw2.delegate_task("material-agent",
		f"Hồ sơ {project} thiếu MTC? Rà lô đã xuất và báo lại.", project=project, context={"missing": "MTC"},
		dedupe_key=f"e2e-a2a-{project}"))
	dup = ok("Giao trùng không tạo việc mới", lambda: gw2.delegate_task("material-agent", "lặp lại", project=project,
		dedupe_key=f"e2e-a2a-{project}"))
	check("Chống trùng việc giao", bool(dup) and dup["duplicate"] is True and dup["name"] == t1["name"])
	blocked("Agent tự giao việc cho chính mình", lambda: gw2.delegate_task("document-agent", "x"), "chính mình")
	as_user("material-agent@alda.local")
	blocked("Agent Vật tư giao cho Agent Hàn (ngoài danh sách)", lambda: gw2.delegate_task("welding-agent", "x"), "không được phép")
	inbox = ok("Agent Vật tư đọc hộp việc", gw2.my_tasks)
	check("Hộp việc có việc vừa giao, kèm ngữ cảnh", bool(inbox) and any(t["name"] == t1["name"] and t["context"] == {"missing": "MTC"} for t in inbox))
	blocked("Giao ngược lại cho agent đã có trong chuỗi (vòng lặp)", lambda: gw2.delegate_task("document-agent", "hỏi lại",
		parent_task=t1["name"]), "vòng lặp")
	ok("Agent Vật tư nhận việc", lambda: gw2.start_task(t1["name"]))
	res = gw2.mtc_gaps(project)
	act = ok("Agent Vật tư tạo đề xuất từ việc được giao (vẫn phải qua người duyệt)", lambda: gw2.propose_action("Cảnh báo",
		f"Rà MTC theo yêu cầu Agent Hồ sơ – {project}", details=str(res)[:500], project=project, dedupe_key=f"e2e-a2a-act-{project}"))
	ok("Agent Vật tư báo kết quả", lambda: gw2.complete_task(t1["name"], {"mtc_gaps": res}, result_action=act["name"]))
	as_user("welding-agent@alda.local")
	blocked("Agent khác không được báo kết quả thay", lambda: gw2.complete_task(t1["name"], "x"), "Chỉ agent được giao")
	as_user("document-agent@alda.local")
	st = ok("Agent giao xem kết quả", lambda: gw2.task_status(t1["name"]))
	check("Việc đã Hoàn thành, có đề xuất đính kèm ở trạng thái Chờ duyệt",
		bool(st) and st["status"] == "Hoàn thành" and frappe.db.get_value("Agent Action", st["result_action"], "status") == "Chờ duyệt")
	as_user("Administrator")
	frappe.db.set_value("Agent Profile", "welding-agent", "enabled", 0)
	as_user("document-agent@alda.local")
	blocked("Không giao việc cho agent đang tắt", lambda: gw2.delegate_task("welding-agent", "x"), "đang tắt")
	as_user("Administrator")
	frappe.db.set_value("Agent Profile", "welding-agent", "enabled", 1)

	# 16. Mở ERPNext từ web bằng tài khoản riêng từng người (không dùng chung Administrator)
	from alda_cim import embed
	as_user(u("kt1"))
	blocked("Người dùng thường không tự cấp đăng nhập ERPNext", lambda: embed.issue_login("x@alda.vn", "engineer"), "tích hợp")
	as_user("alda-bridge@alda.local")
	r = ok("Bridge cấp đăng nhập một lần cho kỹ sư", lambda: embed.issue_login("e2e-web-kythuat@alda.vn", "engineer", "E2E Kỹ thuật"))
	roles = set(frappe.get_roles("e2e-web-kythuat@alda.vn"))
	check("Tài khoản ERPNext riêng có đúng role Kỹ thuật, không có quyền quản trị",
		bool(r) and "ALDA Kỹ thuật" in roles and "System Manager" not in roles and "Accounts Manager" not in roles, str(sorted(roles & set(embed.MANAGED_ROLES))))
	check("Khoá đăng nhập một lần có hạn 60 giây", bool(r) and r["expires_in"] == 60 and frappe.cache.get_value(r["path"].split("key=")[1] and "alda_embed_login:" + r["path"].split("key=")[1]) == "e2e-web-kythuat@alda.vn")
	ok("Đổi vai trò web sang QC thì role ERPNext đổi theo", lambda: embed.issue_login("e2e-web-kythuat@alda.vn", "qc"))
	roles = set(frappe.get_roles("e2e-web-kythuat@alda.vn"))
	check("Role cũ bị gỡ, role mới được thêm", "ALDA QC" in roles and "ALDA Kỹ thuật" not in roles, str(sorted(roles & set(embed.MANAGED_ROLES))))
	blocked("Không cấp cho vai trò Lái xe", lambda: embed.issue_login("e2e-web-laixe@alda.vn", "driver"), "không được mở")
	blocked("Không mạo danh Administrator", lambda: embed.issue_login("Administrator", "admin"), "Không cấp")
	blocked("Không mạo danh tài khoản agent / hệ thống", lambda: embed.issue_login("material-agent@alda.local", "engineer"), "Không cấp")
	as_user("Administrator")
