# Copyright (c) 2026, ALDA
"""Đề xuất / cảnh báo do agent tạo. Agent chỉ được tạo ở trạng thái "Chờ duyệt"/"Đã ghi nhận";
duyệt / từ chối do người có thẩm quyền làm qua alda_cim.agent_gateway.review_action."""

import frappe
from frappe import _
from frappe.model.document import Document

from alda_cim.utils import has_role


class AgentAction(Document):
	def validate(self):
		if has_role("ALDA Agent") and not has_role("System Manager"):
			if self.is_new():
				if self.status not in ("Chờ duyệt", "Đã ghi nhận"):
					frappe.throw(_("Agent chỉ được tạo đề xuất ở trạng thái Chờ duyệt."))
			elif self.has_value_changed("status"):
				frappe.throw(_("Agent không được tự đổi trạng thái đề xuất."), frappe.PermissionError)
