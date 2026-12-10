# Copyright (c) 2026, ALDA
import frappe
from frappe.model.document import Document


class ALDACIMSettings(Document):
	pass


def get_settings():
	return frappe.get_cached_doc("ALDA CIM Settings")


def lines(value):
	return [x.strip() for x in (value or "").splitlines() if x.strip()]
