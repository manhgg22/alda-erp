"""Định nghĩa tool cho Claude — mỗi tool ánh xạ 1-1 sang một hàm của Agent Gateway (ERPNext).

Danh sách tool một agent được thấy = Agent Profile.allowed_tools (lấy từ gateway, không cấu hình ở đây).
Gateway kiểm tra quyền lần nữa ở phía ERPNext, nên tool lọt danh sách cũng không vượt quyền được.
"""

OBJ = {"type": "object", "additionalProperties": False}


def _schema(props: dict, required: list[str] | None = None) -> dict:
	return {**OBJ, "properties": props, "required": required or []}


S = {"type": "string"}
PROJECT = {"type": "string", "description": "Mã đơn dạng DA-YYYY-NNNN"}

TOOL_SPECS: dict[str, dict] = {
	"list_active_orders": {
		"description": "Danh sách mã đơn đang chạy, % hoàn thành và mốc T0–T9 kế tiếp.",
		"input_schema": _schema({}),
	},
	"order_status": {
		"description": "Trạng thái một mã đơn: mốc T0–T9, mốc trễ, lệnh sản xuất, NCR đang mở, mức đầy đủ hồ sơ.",
		"input_schema": _schema({"project": PROJECT}, ["project"]),
	},
	"mtc_gaps": {
		"description": "Lô vật tư áp lực (Heat No.) chưa có chứng chỉ MTC được QC chấp nhận, và MTC đang chờ QC. "
			"Bỏ trống project để rà toàn bộ tồn kho.",
		"input_schema": _schema({"project": PROJECT}),
	},
	"work_order_readiness": {
		"description": "Kiểm tra trước các cổng chặn của lệnh sản xuất (bản vẽ còn hiệu lực, ITP, điểm Hold, MTC vật tư). "
			"Truyền work_order hoặc project.",
		"input_schema": _schema({"work_order": S, "project": PROJECT}),
	},
	"dossier_gaps": {
		"description": "Bộ hồ sơ chất lượng (MDR) của mã đơn: % đầy đủ và các hạng mục còn thiếu.",
		"input_schema": _schema({"project": PROJECT}, ["project"]),
	},
	"welding_status": {
		"description": "WPQ thợ hàn sắp hết hiệu lực trong N ngày, mối hàn chưa chốt, mối hàn chờ NDE.",
		"input_schema": _schema({"project": PROJECT, "days": {"type": "integer"}}),
	},
	"check_welder": {
		"description": "Thợ hàn có đủ điều kiện hàn theo WPS, tư thế, chiều dày tại ngày cho trước không (ASME IX).",
		"input_schema": _schema({"welder": {"type": "string", "description": "Mã nhân viên (Employee)"}, "wps": S,
			"position": {"type": "string", "description": "VD 1G, 2G, 3G"}, "thickness_mm": {"type": "number"},
			"on_date": {"type": "string", "description": "YYYY-MM-DD"}}, ["welder", "wps", "position", "thickness_mm"]),
	},
	"engineering_status": {
		"description": "Bản vẽ chờ duyệt, BOM theo bản vẽ đã bị thay thế, lệnh SX nháp chưa có ITP.",
		"input_schema": _schema({}),
	},
	"search_knowledge": {
		"description": "Tìm trong kho tri thức nội bộ (quy trình, hướng dẫn, bài học kinh nghiệm). Trả về đoạn trích có nguồn.",
		"input_schema": _schema({"query": S, "limit": {"type": "integer"}}, ["query"]),
	},
	"propose_action": {
		"description": "Tạo ĐỀ XUẤT chờ người có thẩm quyền duyệt trong ERPNext (không tự thực hiện). "
			"Dùng khi phát hiện việc cần xử lý. Ghi rõ bằng chứng trong details.",
		"input_schema": _schema({
			"action_type": {"type": "string", "enum": ["Cảnh báo", "Đề xuất", "Tạo NCR nháp", "Tạo phiếu kiểm nháp", "Cập nhật hồ sơ"]},
			"summary": {"type": "string", "description": "Một câu, tối đa 140 ký tự"},
			"details": {"type": "string", "description": "Bằng chứng: số chứng từ, Heat No., ngày..."},
			"project": PROJECT,
			"reference_doctype": S, "reference_name": S,
			"severity": {"type": "string", "enum": ["Thông tin", "Cần xử lý", "Nghiêm trọng"]},
			"payload": {"type": "object", "description": "Dữ liệu cho bản nháp (VD subject/details của NCR)"},
		}, ["action_type", "summary", "details"]),
	},
	"trace_graph": {
		"description": "Đồ thị truy xuất (digital thread) quanh một chứng từ: Heat/lô ↔ MTC ↔ lệnh SX ↔ mã đơn ↔ mối hàn ↔ "
			"WPS/WPQ ↔ phiếu NDE/thử áp ↔ NCR ↔ hồ sơ. Dùng khi cần biết chứng từ này nối với những gì.",
		"input_schema": _schema({
			"doctype": {"type": "string", "enum": ["Batch", "Project", "Work Order", "Weld Joint", "Material Test Certificate",
				"Quality Inspection", "Engineering Drawing", "Non Conformance", "Stock Entry", "Purchase Receipt", "Delivery Note",
				"WPS", "Welder Qualification", "Employee", "Job Card"]},
			"name": S, "depth": {"type": "integer", "description": "1–4, mặc định 2"}}, ["doctype", "name"]),
	},
	"heat_impact": {
		"description": "Truy hồi theo Heat No.: lô nghi lỗi đã vào lệnh SX, mã đơn, mối hàn nào và đã giao cho khách chưa.",
		"input_schema": _schema({"heat_no": S}, ["heat_no"]),
	},
	"delegate_task": {
		"description": "Giao việc cho agent khác (A2A) trong danh sách được phép. Agent nhận làm bằng quyền của chính nó; "
			"kết quả quay về qua task. Không dùng để vượt quyền.",
		"input_schema": _schema({"to_agent": S, "request": S, "project": PROJECT,
			"context": {"type": "object", "description": "Dữ liệu kèm theo (mã chứng từ, Heat No...)"},
			"parent_task": {"type": "string", "description": "Mã việc cha nếu đang xử lý một việc được giao"}}, ["to_agent", "request"]),
	},
	"my_tasks": {
		"description": "Hộp việc: các việc agent khác giao cho mình còn mở.",
		"input_schema": _schema({}),
	},
	"complete_task": {
		"description": "Báo kết quả một việc được giao.",
		"input_schema": _schema({"name": S, "result": S,
			"status": {"type": "string", "enum": ["Hoàn thành", "Từ chối", "Lỗi"]}, "result_action": S}, ["name", "result"]),
	},
}


def claude_tools(allowed: list[str]) -> list[dict]:
	"""Tool definitions theo thứ tự cố định (giữ prefix ổn định cho prompt caching)."""
	return [{"name": n, **TOOL_SPECS[n]} for n in sorted(allowed) if n in TOOL_SPECS]
