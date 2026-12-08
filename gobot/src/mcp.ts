// MCP server "alda" — cho Hermes Agent (hoặc agent khác) tra cứu tiến độ đơn hàng ALDA.
//   node gobot/node_modules/tsx/dist/cli.mjs gobot/src/mcp.ts      (stdio)
//
// CHỈ ĐỌC: 4 công cụ, mỗi công cụ gọi đúng 1 hàm gobot_* qua role Postgres `gobot`
// (role này không đọc trực tiếp được bảng nào, hàm không trả SĐT/MST/người liên hệ).
// KHÔNG có công cụ đọc hộp thư Zalo (data/inbox.jsonl là tin nhắn THẬT — chưa được ALDA cho phép
// đưa ra dịch vụ AI bên ngoài) và không có công cụ ghi/gửi nào.
//
// Lưu ý: stdout là kênh JSON-RPC — không console.log ở đây (dùng console.error nếu cần).
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { config } from "./config.js";
import { pool } from "./db.js";
import {
  formatActiveOrders, formatLateOrders, formatOrderStatus, formatWeeklySummary,
  getActiveOrders, getLateOrders, getOrderStatus, getWeeklySummary,
} from "./tools.js";
import { extractOrderCodes } from "./router.js";

// Chỉ cho phép DB local (dữ liệu mẫu). Nối vào DB thật cần ALDA đồng ý đưa dữ liệu ra AI bên ngoài.
if (!/^(127\.0\.0\.1|localhost)$/.test(config.db.host)) {
  console.error(`[alda-mcp] Từ chối: GOBOT_DB_HOST=${config.db.host} không phải DB local.`);
  process.exit(1);
}

const server = new McpServer({ name: "alda", version: "0.1.0" });

const ok = (text: string, data: unknown) => ({
  content: [
    { type: "text" as const, text },
    { type: "text" as const, text: "JSON:\n" + JSON.stringify(data) },
  ],
});
const fail = (e: unknown) => ({
  isError: true,
  content: [{ type: "text" as const, text: `Lỗi tra ERP: ${(e as Error).message}` }],
});

server.registerTool(
  "order_status",
  {
    title: "Tiến độ một đơn hàng",
    description:
      "Tra tiến độ đơn hàng ALDA theo mã DA-YYYY-NNNN: trạng thái, mốc T0–T9 đang ở đâu, % tiến độ, " +
      "hạn mốc, hạn giao, tình hình, phát sinh đang mở. Dùng cho câu hỏi kiểu 'đơn X đến đâu rồi'.",
    inputSchema: { code: z.string().describe("Mã đơn, ví dụ DA-2026-0001 (chấp nhận 'da 2026 1')") },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async ({ code }) => {
    try {
      const norm = extractOrderCodes(code)[0] ?? code.trim().toUpperCase();
      const o = await getOrderStatus(norm);
      if (!o) return ok(`Không tìm thấy đơn ${norm} trong ERP.`, null);
      return ok(formatOrderStatus(o), o);
    } catch (e) { return fail(e); }
  },
);

server.registerTool(
  "late_orders",
  {
    title: "Đơn đang trễ",
    description:
      "Danh sách đơn đang trễ hôm nay: quá hạn giao hoặc có mốc T0–T9 quá hạn kế hoạch mà chưa xong, " +
      "kèm số ngày trễ. Dùng cho 'hôm nay đơn nào trễ'.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async () => {
    try { const r = await getLateOrders(); return ok(formatLateOrders(r), r); } catch (e) { return fail(e); }
  },
);

server.registerTool(
  "weekly_summary",
  {
    title: "Tóm tắt tuần",
    description:
      "Tóm tắt tuần hiện tại (thứ Hai–Chủ nhật): số đơn đang chạy, đơn mới, đơn hoàn thành, mốc đã xong, " +
      "đơn trễ, đơn sắp tới hạn giao 7 ngày, số phát sinh đang mở.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async () => {
    try { const r = await getWeeklySummary(); return ok(formatWeeklySummary(r), r); } catch (e) { return fail(e); }
  },
);

server.registerTool(
  "active_orders",
  {
    title: "Đơn đang chạy",
    description: "Danh sách mọi đơn chưa xong/chưa huỷ: mốc hiện tại, % tiến độ, hạn giao, cờ quá hạn.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async () => {
    try { const r = await getActiveOrders(); return ok(formatActiveOrders(r), r); } catch (e) { return fail(e); }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
const close = async () => { await pool.end().catch(() => {}); process.exit(0); };
process.stdin.on("close", close);
process.on("SIGTERM", close);
