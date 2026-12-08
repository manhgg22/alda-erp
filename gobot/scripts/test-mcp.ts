// Kiểm tra MCP server "alda" độc lập (không cần Hermes): khởi chạy qua stdio, liệt kê tool, gọi thử.
//   npm run test:mcp
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ROOT } from "../src/config.js";

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs"), path.join(ROOT, "src", "mcp.ts")],
  stderr: "inherit",
});
const client = new Client({ name: "alda-mcp-test", version: "0.0.1" });
await client.connect(transport);
const { tools } = await client.listTools();
console.log("Tools:", tools.map((t) => t.name).join(", "));
const expected = ["active_orders", "late_orders", "order_status", "weekly_summary"];
const names = tools.map((t) => t.name).sort();
if (JSON.stringify(names) !== JSON.stringify(expected)) { console.error("✗ Danh sách tool sai"); process.exit(1); }
const r = await client.callTool({ name: "order_status", arguments: { code: "da 2026 1" } });
const first = (r.content as { type: string; text: string }[])[0].text;
console.log("\norder_status(\"da 2026 1\"):\n" + first);
const late = await client.callTool({ name: "late_orders", arguments: {} });
console.log("\nlate_orders:\n" + (late.content as { text: string }[])[0].text.split("\n")[0]);
await client.close();
console.log(first.includes("DA-2026-0001") ? "\nOK — MCP server hoạt động" : "\n✗ Kết quả không như mong đợi");
