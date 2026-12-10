"""Sinh file DocType JSON chuẩn Frappe từ tools/doctype_spec.py. Xem docstring của doctype_spec."""

import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.join(os.path.dirname(HERE), "alda_cim")
sys.path.insert(0, HERE)
from doctype_spec import DOCTYPES  # noqa: E402

TS = "2026-12-08 00:00:00.000000"
BREAKS = {"SB": "Section Break", "CB": "Column Break", "TB": "Tab Break"}


def scrub(s):
	return re.sub(r"[^a-z0-9_]", "", s.lower().replace(" ", "_").replace("-", "_"))


def build(spec):
	fields, order = [], []
	nbreak = 0
	for fieldname, ftype, label, options, extra in spec["fields"]:
		if ftype in BREAKS:
			nbreak += 1
			fieldname = f"{scrub(ftype)}_{nbreak}" if ftype != "SB" else f"section_{nbreak}"
			if ftype == "CB":
				fieldname = f"column_{nbreak}"
			ftype = BREAKS[ftype]
		f = {"fieldname": fieldname, "fieldtype": ftype}
		if label:
			f["label"] = label
		if options:
			f["options"] = options
		for k, v in extra.items():
			f[k] = v
		fields.append(f)
		order.append(fieldname)
	if spec.get("submittable"):
		fields.append({"fieldname": "amended_from", "fieldtype": "Link", "label": "Sửa đổi từ",
			"options": spec["name"], "no_copy": 1, "print_hide": 1, "read_only": 1, "search_index": 1})
		order.append("amended_from")

	autoname = spec.get("autoname")
	naming_rule = ""
	if autoname:
		if autoname.startswith("field:"):
			naming_rule = "By fieldname"
		elif autoname.startswith("format:"):
			naming_rule = "Expression"
		else:
			naming_rule = "Expression (old style)"

	doc = {
		"actions": [],
		"allow_rename": 0,
		"creation": TS,
		"doctype": "DocType",
		"engine": "InnoDB",
		"field_order": order,
		"fields": fields,
		"index_web_pages_for_search": 0,
		"links": [],
		"modified": TS,
		"modified_by": "Administrator",
		"module": spec["module"],
		"name": spec["name"],
		"owner": "Administrator",
		"permissions": [] if spec.get("istable") else spec.get("permissions", []),
		"row_format": "Dynamic",
		"sort_field": "creation",
		"sort_order": "DESC",
		"states": [],
	}
	if spec.get("issingle"):
		doc["issingle"] = 1
	if spec.get("istable"):
		doc["istable"] = 1
		doc["editable_grid"] = 1
	else:
		doc["track_changes"] = 1
		if autoname:
			doc["autoname"] = autoname
			doc["naming_rule"] = naming_rule
	if spec.get("submittable"):
		doc["is_submittable"] = 1
	for k in ("title_field", "search_fields"):
		if spec.get(k):
			doc[k] = spec[k]
	if spec.get("title_field"):
		doc["show_title_field_in_link"] = 1
	return doc


CONTROLLER = '''# Copyright (c) 2026, ALDA
from frappe.model.document import Document


class {cls}(Document):
	pass
'''


def main():
	for spec in DOCTYPES:
		mod = scrub(spec["module"])
		dn = scrub(spec["name"])
		d = os.path.join(APP, mod, "doctype", dn)
		os.makedirs(d, exist_ok=True)
		for init in (os.path.join(APP, mod, "__init__.py"), os.path.join(APP, mod, "doctype", "__init__.py"), os.path.join(d, "__init__.py")):
			if not os.path.exists(init):
				open(init, "w").close()
		with open(os.path.join(d, dn + ".json"), "w", encoding="utf-8", newline="\n") as f:
			json.dump(build(spec), f, ensure_ascii=False, indent=1, sort_keys=True)
			f.write("\n")
		py = os.path.join(d, dn + ".py")
		if not os.path.exists(py):
			with open(py, "w", encoding="utf-8", newline="\n") as f:
				f.write(CONTROLLER.format(cls=spec["name"].replace(" ", "")))
		print("ok", spec["module"], "/", spec["name"])


if __name__ == "__main__":
	main()
