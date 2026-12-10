# alda-agents: tầng AI agent cho ERPNext

Agent **không phê duyệt gì**. Agent đọc ERPNext qua Agent Gateway (`alda_cim.agent_gateway`) bằng token riêng của
từng agent, rồi tạo đề xuất (Agent Action "Chờ duyệt"). Con người duyệt trong ERPNext; khi được duyệt, hành động chạy
dưới quyền của người duyệt.

| Thành phần | Vai trò |
|---|---|
| `sweeps.py` | Lượt quét theo luật (không dùng LLM) cho 4 agent: vật tư/MTC, hồ sơ, hàn, kỹ thuật. Có chống trùng bằng `dedupe_key` |
| `llm.py` | Agent hội thoại: vòng lặp tool-use trên Claude (`claude-opus-5-5`), chỉ dùng tool mà Agent Profile cho phép |
| `graph.py` | LangGraph: định tuyến giữa sweep và hỏi đáp |
| `workflows.py`, `worker.py` | Temporal: quét hằng ngày lúc 07:00 (giờ VN); đề xuất "Nghiêm trọng" được nhắc lại nếu sau 24 giờ chưa duyệt |
| `knowledge.py` | Knowledge Document → pgvector + full-text. Embedding chạy **cục bộ** (fastembed, đa ngôn ngữ) |
| `mcp_server.py` | MCP server (stdio) để Claude Desktop hoặc client MCP khác dùng chung bộ tool |
| `api.py` | FastAPI tại 127.0.0.1:8098: `/health`, `/sweep/{agent}`, `/ask`, `/knowledge/reindex`, `/knowledge/search` |
| `telemetry.py` | OpenTelemetry; mọi đề xuất đều gắn `trace_id`, model và số token |

## Cài đặt

```bash
cd agents
py -3.11 -m venv .venv && .venv/Scripts/python -m pip install -r requirements.txt
docker compose -p alda-agents up -d        # pgvector :54340, Temporal :7233, Temporal UI :8233
docker compose -p alda-erpnext -f ../erpnext/compose.yml exec -T backend \
  bench --site frontend execute alda_cim.setup.issue_agent_keys > .env.agents
```

`.env.agents` chứa secret và đã được gitignore. Mỗi lần cấp khoá mới thì khoá cũ hết hiệu lực.

## Chạy

```bash
.venv/Scripts/python -m alda_agents.cli sweep            # quét cả 4 agent (hoặc: sweep document-agent)
.venv/Scripts/python -m alda_agents.cli reindex          # dựng lại chỉ mục tri thức
.venv/Scripts/python -m alda_agents.cli search "áp suất thử thuỷ lực"
.venv/Scripts/python -m alda_agents.worker --schedule    # tạo lịch 07:00 trên Temporal
.venv/Scripts/python -m alda_agents.worker               # worker chạy nền (cần chạy thường trực để lịch có tác dụng)
.venv/Scripts/python -m alda_agents.worker --once        # chạy một lượt ngay
.venv/Scripts/python -m uvicorn alda_agents.api:app --port 8098
ALDA_AGENT_ID=welding-agent .venv/Scripts/python -m alda_agents.mcp_server
```

## Hỏi đáp bằng Claude: mặc định TẮT

Hỏi đáp sẽ gửi dữ liệu ERP (đơn hàng, Heat, tên thợ hàn…) ra Anthropic, nên chỉ bật khi ALDA đã đồng ý:

```bash
ant auth login   # hoặc đặt ANTHROPIC_API_KEY
set ALDA_ALLOW_EXTERNAL_LLM=1      # hoặc ghi vào agents/.env
.venv/Scripts/python -m alda_agents.cli ask "DA-2026-0001 còn thiếu gì để giao hàng?" --agent document-agent
```

Nếu Claude Code báo phiên `/login` của chính nó sắp hết hạn hoặc đã hết, hãy chạy `/login` trước. Nếu không, Claude
Code có thể tự chuyển sang dùng phiên đăng nhập này mà không hỏi, khi đó cuộc hội thoại sẽ được gửi tới tổ chức
Console và bị tính phí.

Khi chưa bật, sweep, tìm kiếm tri thức, MCP và Temporal vẫn chạy bình thường vì không dùng AI bên ngoài.

## A2A và đồ thị tri thức

```bash
.venv/Scripts/python -m alda_agents.cli inbox all                     # mỗi agent xử lý việc được agent khác giao
.venv/Scripts/python -m alda_agents.cli trace Project DA-2026-0001 --depth 2 --mermaid
.venv/Scripts/python -m alda_agents.cli heat 77812                    # truy hồi theo Heat No.
```

- **Lượt quét của Agent Hồ sơ:** thấy hồ sơ thiếu hạng mục nào thì giao việc cho agent chuyên trách hạng mục đó
  (MTC → Vật tư; WPS / WPQ / mối hàn / NDE → Hàn; Bản vẽ / ITP → Kỹ thuật).
- **`DailySweepWorkflow` (Temporal):** sau lượt quét, chạy `inbox_activity` cho từng agent.
- **Cách xử lý hộp việc:**
  - Chưa bật AI bên ngoài: dùng bộ xử lý xác định (`alda_agents/a2a.py`).
  - Đã bật `ALDA_ALLOW_EXTERNAL_LLM=1`: Claude đọc yêu cầu và tự chọn tool trong quyền của agent nhận.
- **MCP server:** có thêm `trace_graph`, `heat_impact`, `agent_cards`, `delegate_task`, `my_tasks`, `complete_task`.

## Kiểm thử

```bash
.venv/Scripts/python -m pytest -q     # offline: gateway giả, Claude giả, Temporal tua thời gian
```
