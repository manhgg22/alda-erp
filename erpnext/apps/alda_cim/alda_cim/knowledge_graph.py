"""Đồ thị tri thức chế tạo (digital thread) dựng trực tiếp từ liên kết trong ERPNext.

Không có kho graph riêng: mỗi nút là một chứng từ ERPNext (DocType:name), mỗi cạnh là một liên kết thật
(Link field, bảng con, lô đã xuất...). Nhờ vậy đồ thị luôn đúng với dữ liệu hiện hành, không phải đồng bộ.

Hai truy vấn chính:
- trace(doctype, name, depth): mở rộng theo chiều rộng quanh một chứng từ → nodes/edges (hoặc Mermaid).
- heat_impact(heat_no): một Heat bị nghi lỗi thì ảnh hưởng tới những lệnh SX, mã đơn, mối hàn, phiếu giao nào
  (truy hồi / recall) — chỉ đi XUÔI dòng vật liệu, không lan sang lô khác.
"""

from collections import deque

import frappe

MAX_NODES = 300


def _nid(dt, dn):
	return f"{dt}:{dn}"


def _vals(dt, dn, fields):
	return frappe.db.get_value(dt, dn, fields, as_dict=True) or {}


def _all(dt, filters, field="name"):
	return [r for r in frappe.get_all(dt, filters=filters, pluck=field) if r]


def _batch_vouchers(batch):
	"""Chứng từ kho đã dùng lô (cả cột batch_no cũ lẫn Serial and Batch Bundle của v15+)."""
	out = set()
	for dt, child in (("Stock Entry", "Stock Entry Detail"), ("Purchase Receipt", "Purchase Receipt Item"),
			("Delivery Note", "Delivery Note Item")):
		for p in frappe.get_all(child, filters={"batch_no": batch, "docstatus": 1}, pluck="parent"):
			out.add((dt, p))
	bundles = frappe.get_all("Serial and Batch Entry", filters={"batch_no": batch}, pluck="parent")
	if bundles:
		for b in frappe.get_all("Serial and Batch Bundle", filters={"name": ["in", bundles], "docstatus": 1,
				"voucher_type": ["in", ["Stock Entry", "Purchase Receipt", "Delivery Note"]]}, fields=["voucher_type", "voucher_no"]):
			if b.voucher_no:
				out.add((b.voucher_type, b.voucher_no))
	return sorted(out)


def _voucher_batches(dt, dn):
	child = {"Stock Entry": "Stock Entry Detail", "Purchase Receipt": "Purchase Receipt Item", "Delivery Note": "Delivery Note Item"}[dt]
	out = set()
	for r in frappe.get_all(child, filters={"parent": dn}, fields=["batch_no", "serial_and_batch_bundle"]):
		if r.batch_no:
			out.add(r.batch_no)
		elif r.serial_and_batch_bundle:
			out.update(b for b in frappe.get_all("Serial and Batch Entry", filters={"parent": r.serial_and_batch_bundle}, pluck="batch_no") if b)
	return sorted(out)


# ───────────── quan hệ của từng loại nút: trả [(quan hệ, doctype, name)] ─────────────
def _rel_batch(dn):
	v = _vals("Batch", dn, ["item"])
	out = [("vật tư", "Item", v.get("item"))]
	out += [("chứng chỉ", "Material Test Certificate", n) for n in _all("Material Test Certificate", {"batch_no": dn, "docstatus": ["<", 2]})]
	out += [("dùng trong", dt, n) for dt, n in _batch_vouchers(dn)]
	return out


def _rel_mtc(dn):
	v = _vals("Material Test Certificate", dn, ["batch_no", "purchase_receipt", "supplier"])
	out = [("của lô", "Batch", v.get("batch_no")), ("nhập theo", "Purchase Receipt", v.get("purchase_receipt")),
		("nhà cung cấp", "Supplier", v.get("supplier"))]
	out += [("NCR", "Non Conformance", n) for n in _all("Non Conformance", {"custom_reference_doctype": "Material Test Certificate", "custom_reference_name": dn})]
	return out


def _rel_stock_entry(dn):
	v = _vals("Stock Entry", dn, ["work_order", "project"])
	out = [("cho lệnh SX", "Work Order", v.get("work_order")), ("mã đơn", "Project", v.get("project"))]
	out += [("lô", "Batch", b) for b in _voucher_batches("Stock Entry", dn)]
	return out


def _rel_receipt(dn):
	return [("lô nhập", "Batch", b) for b in _voucher_batches("Purchase Receipt", dn)] + \
		[("MTC", "Material Test Certificate", n) for n in _all("Material Test Certificate", {"purchase_receipt": dn, "docstatus": ["<", 2]})]


def _rel_delivery(dn):
	v = _vals("Delivery Note", dn, ["project", "customer"])
	return [("mã đơn", "Project", v.get("project")), ("khách hàng", "Customer", v.get("customer"))] + \
		[("lô giao", "Batch", b) for b in _voucher_batches("Delivery Note", dn)]


def _rel_work_order(dn):
	v = _vals("Work Order", dn, ["project", "bom_no", "custom_itp", "production_item"])
	out = [("mã đơn", "Project", v.get("project")), ("BOM", "BOM", v.get("bom_no")), ("ITP", "ITP", v.get("custom_itp")),
		("sản phẩm", "Item", v.get("production_item"))]
	out += [("công đoạn", "Job Card", n) for n in _all("Job Card", {"work_order": dn, "docstatus": ["<", 2]})]
	out += [("mối hàn", "Weld Joint", n) for n in _all("Weld Joint", {"work_order": dn, "docstatus": ["<", 2]})]
	out += [("phiếu kiểm", "Quality Inspection", n) for n in _all("Quality Inspection", {"custom_work_order": dn, "docstatus": ["<", 2]})]
	out += [("xuất/nhập kho", "Stock Entry", n) for n in _all("Stock Entry", {"work_order": dn, "docstatus": 1})]
	return out


def _rel_project(dn):
	out = []
	for rel, dt, f in (("bản vẽ", "Engineering Drawing", "project"), ("ITP", "ITP", "project"), ("lệnh SX", "Work Order", "project"),
			("mối hàn", "Weld Joint", "project"), ("phiếu kiểm", "Quality Inspection", "custom_project"),
			("NCR", "Non Conformance", "custom_project"), ("đối chiếu thông số", "Spec Cross Check", "project"),
			("đơn bán", "Sales Order", "project"), ("phiếu giao", "Delivery Note", "project")):
		flt = {f: dn}
		if frappe.get_meta(dt).is_submittable:
			flt["docstatus"] = ["<", 2]
		out += [(rel, dt, n) for n in _all(dt, flt)]
	if frappe.db.exists("Project Dossier", dn):
		out.append(("hồ sơ", "Project Dossier", dn))
	return out


def _rel_weld_joint(dn):
	v = _vals("Weld Joint", dn, ["project", "work_order", "wps", "drawing", "nde_inspection", "job_card"])
	out = [("mã đơn", "Project", v.get("project")), ("lệnh SX", "Work Order", v.get("work_order")), ("WPS", "WPS", v.get("wps")),
		("bản vẽ", "Engineering Drawing", v.get("drawing")), ("NDE", "Quality Inspection", v.get("nde_inspection")),
		("công đoạn", "Job Card", v.get("job_card"))]
	for w in frappe.get_all("Weld Joint Welder", filters={"parent": dn}, fields=["welder", "wpq"]):
		out += [("thợ hàn", "Employee", w.welder), ("WPQ", "Welder Qualification", w.wpq)]
	return out


def _rel_wps(dn):
	return [("PQR", "PQR", p) for p in _all("WPS PQR", {"parent": dn}, "pqr")]


def _rel_wpq(dn):
	v = _vals("Welder Qualification", dn, ["welder", "test_wps"])
	return [("thợ hàn", "Employee", v.get("welder")), ("WPS thi", "WPS", v.get("test_wps"))]


def _rel_employee(dn):
	return [("WPQ", "Welder Qualification", n) for n in _all("Welder Qualification", {"welder": dn, "docstatus": ["<", 2]})]


def _rel_qi(dn):
	v = _vals("Quality Inspection", dn, ["custom_project", "custom_work_order", "custom_weld_joint", "reference_type", "reference_name"])
	out = [("mã đơn", "Project", v.get("custom_project")), ("lệnh SX", "Work Order", v.get("custom_work_order")),
		("mối hàn", "Weld Joint", v.get("custom_weld_joint"))]
	if v.get("reference_type") in ("Job Card", "Purchase Receipt", "Delivery Note", "Stock Entry"):
		out.append(("kiểm cho", v["reference_type"], v.get("reference_name")))
	out += [("NCR", "Non Conformance", n) for n in _all("Non Conformance", {"custom_quality_inspection": dn})]
	return out


def _rel_drawing(dn):
	v = _vals("Engineering Drawing", dn, ["project", "item_code", "parent_drawing", "superseded_by"])
	out = [("mã đơn", "Project", v.get("project")), ("sản phẩm", "Item", v.get("item_code")),
		("bản vẽ cấp trên", "Engineering Drawing", v.get("parent_drawing")), ("thay thế bởi", "Engineering Drawing", v.get("superseded_by"))]
	out += [("bản vẽ con", "Engineering Drawing", n) for n in _all("Engineering Drawing", {"parent_drawing": dn, "docstatus": ["<", 2]})]
	return out


def _rel_ncr(dn):
	v = _vals("Non Conformance", dn, ["custom_project", "custom_reference_doctype", "custom_reference_name", "custom_quality_inspection"])
	out = [("mã đơn", "Project", v.get("custom_project")), ("phiếu kiểm", "Quality Inspection", v.get("custom_quality_inspection"))]
	if v.get("custom_reference_doctype") and v.get("custom_reference_name"):
		out.append(("về chứng từ", v["custom_reference_doctype"], v["custom_reference_name"]))
	return out


def _rel_job_card(dn):
	v = _vals("Job Card", dn, ["work_order"])
	return [("lệnh SX", "Work Order", v.get("work_order"))] + \
		[("mối hàn", "Weld Joint", n) for n in _all("Weld Joint", {"job_card": dn, "docstatus": ["<", 2]})]


RELATIONS = {
	"Batch": _rel_batch, "Material Test Certificate": _rel_mtc, "Stock Entry": _rel_stock_entry,
	"Purchase Receipt": _rel_receipt, "Delivery Note": _rel_delivery, "Work Order": _rel_work_order,
	"Project": _rel_project, "Weld Joint": _rel_weld_joint, "WPS": _rel_wps, "Welder Qualification": _rel_wpq,
	"Employee": _rel_employee, "Quality Inspection": _rel_qi, "Engineering Drawing": _rel_drawing,
	"Non Conformance": _rel_ncr, "Job Card": _rel_job_card,
}

# Thông tin hiển thị gọn cho từng loại nút (không lấy giá, SĐT, MST).
LABEL_FIELDS = {
	"Batch": ["custom_heat_no", "item"], "Material Test Certificate": ["verification_status", "material_spec"],
	"Work Order": ["status", "production_item"], "Project": ["project_name", "status"], "Weld Joint": ["joint_no", "docstatus"],
	"Quality Inspection": ["quality_inspection_template", "status"], "Engineering Drawing": ["title", "status"],
	"Non Conformance": ["subject", "status"], "WPS": ["status"], "Welder Qualification": ["welder_name", "status"],
	"Employee": ["employee_name"], "Delivery Note": ["status"], "Stock Entry": ["purpose"], "Job Card": ["operation", "status"],
}


def _label(dt, dn):
	f = LABEL_FIELDS.get(dt)
	if not f:
		return dn, {}
	v = _vals(dt, dn, f)
	info = {k: v.get(k) for k in f if v.get(k) not in (None, "")}
	if dt == "Batch" and info.get("custom_heat_no"):
		return f"Heat {info['custom_heat_no']}", info
	return dn, info


def trace(doctype, name, depth=2, max_nodes=MAX_NODES):
	if doctype not in RELATIONS:
		frappe.throw(f"Chưa hỗ trợ truy vết từ {doctype}. Hỗ trợ: {', '.join(RELATIONS)}")
	if not frappe.db.exists(doctype, name):
		frappe.throw(f"Không có {doctype} {name}")
	depth = max(1, min(int(depth or 2), 4))
	start = _nid(doctype, name)
	nodes, edges, seen_edges = {}, [], set()
	q = deque([(doctype, name, 0)])
	truncated = False
	while q:
		dt, dn, d = q.popleft()
		nid = _nid(dt, dn)
		if nid in nodes:
			continue
		if len(nodes) >= max_nodes:
			truncated = True
			break
		label, info = _label(dt, dn)
		nodes[nid] = {"id": nid, "doctype": dt, "name": dn, "label": label, "info": info, "hop": d}
		if d >= depth or dt not in RELATIONS:
			continue
		for rel, ndt, ndn in RELATIONS[dt](dn):
			if not ndn:
				continue
			other = _nid(ndt, ndn)
			key = tuple(sorted((nid, other))) + (rel,)
			if key not in seen_edges:
				seen_edges.add(key)
				edges.append({"from": nid, "to": other, "rel": rel})
			if other not in nodes:
				q.append((ndt, ndn, d + 1))
	# bỏ cạnh trỏ ra nút bị cắt do vượt giới hạn
	edges = [e for e in edges if e["from"] in nodes and e["to"] in nodes]
	return {"start": start, "depth": depth, "nodes": list(nodes.values()), "edges": edges, "truncated": truncated}


def heat_impact(heat_no):
	"""Truy hồi: Heat → lô → chứng từ xuất kho → lệnh SX → mã đơn / mối hàn / phiếu giao."""
	batches = frappe.get_all("Batch", filters={"custom_heat_no": heat_no}, fields=["name", "item"])
	if not batches:
		frappe.throw(f"Không có lô nào mang Heat No. {heat_no}")
	work_orders, projects, deliveries, received = set(), set(), set(), set()
	for b in batches:
		for dt, dn in _batch_vouchers(b.name):
			if dt == "Purchase Receipt":
				received.add(dn)
			elif dt == "Delivery Note":
				deliveries.add(dn)
				p = frappe.db.get_value("Delivery Note", dn, "project")
				if p:
					projects.add(p)
			else:
				v = _vals("Stock Entry", dn, ["work_order", "project", "purpose"])
				if v.get("work_order"):
					work_orders.add(v["work_order"])
				if v.get("project"):
					projects.add(v["project"])
	for wo in work_orders:
		p = frappe.db.get_value("Work Order", wo, "project")
		if p:
			projects.add(p)
	for p in projects:
		deliveries.update(_all("Delivery Note", {"project": p, "docstatus": 1}))
	joints = _all("Weld Joint", {"work_order": ["in", list(work_orders)], "docstatus": ["<", 2]}) if work_orders else []
	mtcs = frappe.get_all("Material Test Certificate", filters={"batch_no": ["in", [b.name for b in batches]], "docstatus": ["<", 2]},
		fields=["name", "verification_status", "certificate_no"])
	return {
		"heat_no": heat_no, "batches": batches, "mtc": mtcs, "purchase_receipts": sorted(received),
		"work_orders": sorted(work_orders), "projects": sorted(projects), "weld_joints": sorted(joints),
		"delivered": sorted(deliveries),
		"summary": f"Heat {heat_no}: {len(batches)} lô, {len(work_orders)} lệnh SX, {len(projects)} mã đơn, "
			f"{len(joints)} mối hàn, {len(deliveries)} phiếu đã giao cho khách.",
	}


def to_mermaid(g):
	ids = {n["id"]: f"n{i}" for i, n in enumerate(g["nodes"])}
	lines = ["graph LR"]
	for n in g["nodes"]:
		label = f"{n['doctype']}<br/>{n['label']}".replace('"', "'")
		lines.append(f'  {ids[n["id"]]}["{label}"]')
	for e in g["edges"]:
		lines.append(f'  {ids[e["from"]]} -->|{e["rel"]}| {ids[e["to"]]}')
	return "\n".join(lines)
