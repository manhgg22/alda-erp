"""MCP server (stdio) bọc Agent Gateway — để Hermes / Claude Desktop / client MCP khác dùng chung bộ tool.

Chạy:  ALDA_AGENT_ID=material-agent  .venv/Scripts/python -m alda_agents.mcp_server
Server dùng token của đúng agent đó; quyền vẫn do ERPNext (Agent Profile.allowed_tools) quyết định.
"""

import os

from mcp.server.mcpserver import MCPServer

from .erp import Gateway

AGENT = os.getenv("ALDA_AGENT_ID", "document-agent")
gw = Gateway(AGENT)
mcp = MCPServer(f"alda-{AGENT}", instructions="Tool vận hành ERPNext của ALDA. Agent chỉ đọc và tạo đề xuất chờ người duyệt.")


@mcp.tool()
def list_active_orders() -> list:
	"""Danh sách mã đơn đang chạy, % hoàn thành và mốc T0–T9 kế tiếp."""
	return gw.call("list_active_orders")


@mcp.tool()
def order_status(project: str) -> dict:
	"""Trạng thái mã đơn DA-YYYY-NNNN: mốc, lệnh SX, NCR mở, mức đầy đủ hồ sơ."""
	return gw.call("order_status", project=project)


@mcp.tool()
def mtc_gaps(project: str | None = None) -> dict:
	"""Lô vật tư áp lực chưa có MTC được chấp nhận; MTC chờ QC."""
	return gw.call("mtc_gaps", project=project)


@mcp.tool()
def work_order_readiness(work_order: str | None = None, project: str | None = None) -> list:
	"""Kiểm tra trước các cổng chặn của lệnh sản xuất."""
	return gw.call("work_order_readiness", work_order=work_order, project=project)


@mcp.tool()
def dossier_gaps(project: str) -> dict:
	"""Hạng mục hồ sơ chất lượng còn thiếu của mã đơn."""
	return gw.call("dossier_gaps", project=project)


@mcp.tool()
def welding_status(project: str | None = None, days: int = 30) -> dict:
	"""WPQ sắp hết hạn, mối hàn chưa chốt / chờ NDE."""
	return gw.call("welding_status", project=project, days=days)


@mcp.tool()
def check_welder(welder: str, wps: str, position: str, thickness_mm: float, on_date: str | None = None) -> dict:
	"""Thợ hàn có đủ điều kiện theo WPS / tư thế / chiều dày không."""
	return gw.call("check_welder", welder=welder, wps=wps, position=position, thickness_mm=thickness_mm, on_date=on_date)


@mcp.tool()
def engineering_status() -> dict:
	"""Bản vẽ chờ duyệt, BOM theo bản vẽ đã thay thế, lệnh SX nháp thiếu ITP."""
	return gw.call("engineering_status")


@mcp.tool()
def search_knowledge(query: str, limit: int = 5) -> list:
	"""Tìm trong kho tri thức nội bộ."""
	return gw.call("search_knowledge", query=query, limit=limit)


@mcp.tool()
def propose_action(action_type: str, summary: str, details: str, project: str | None = None,
		reference_doctype: str | None = None, reference_name: str | None = None, severity: str = "Cần xử lý") -> dict:
	"""Tạo đề xuất CHỜ NGƯỜI DUYỆT trong ERPNext (agent không tự thực hiện)."""
	return gw.call("propose_action", action_type=action_type, summary=summary, details=details, project=project,
		reference_doctype=reference_doctype, reference_name=reference_name, severity=severity, model="mcp-client")


@mcp.tool()
def trace_graph(doctype: str, name: str, depth: int = 2, fmt: str = "json") -> dict:
	"""Đồ thị truy xuất quanh một chứng từ (Batch, Project, Work Order, Weld Joint...). fmt='mermaid' để vẽ."""
	return gw.call("trace_graph", doctype=doctype, name=name, depth=depth, fmt=fmt)


@mcp.tool()
def heat_impact(heat_no: str) -> dict:
	"""Truy hồi theo Heat No.: lệnh SX, mã đơn, mối hàn, phiếu giao bị ảnh hưởng."""
	return gw.call("heat_impact", heat_no=heat_no)


@mcp.tool()
def agent_cards() -> dict:
	"""Danh bạ agent (A2A Agent Card) và agent nào mình được giao việc."""
	return gw.call("agent_cards")


@mcp.tool()
def delegate_task(to_agent: str, request: str, project: str | None = None, context: dict | None = None,
		parent_task: str | None = None) -> dict:
	"""Giao việc cho agent khác (A2A). Không chuyển quyền: agent nhận chỉ dùng tool của chính nó."""
	return gw.call("delegate_task", to_agent=to_agent, request=request, project=project, context=context, parent_task=parent_task)


@mcp.tool()
def my_tasks() -> list:
	"""Hộp việc: việc agent khác giao cho mình."""
	return gw.call("my_tasks")


@mcp.tool()
def complete_task(name: str, result: str, status: str = "Hoàn thành", result_action: str | None = None) -> dict:
	"""Báo kết quả việc được giao (Hoàn thành / Từ chối / Lỗi)."""
	return gw.call("complete_task", name=name, result=result, status=status, result_action=result_action)


if __name__ == "__main__":
	mcp.run()
