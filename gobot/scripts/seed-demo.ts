// Nạp DỮ LIỆU MẪU cho demo (5 đơn DA-2026-0001..0005) vào Supabase LOCAL.
//   npm run seed:demo
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { ROOT, config } from "../src/config.js";

if (!/127\.0\.0\.1|localhost/.test(config.adminDbUrl)) {
  console.error("Từ chối: seed:demo chỉ chạy với DB local (ADMIN_DB_URL phải là 127.0.0.1/localhost).");
  process.exit(1);
}
const sql = fs.readFileSync(path.join(ROOT, "..", "backend", "supabase", "demo", "gobot_seed.sql"), "utf8");
const c = new pg.Client({ connectionString: config.adminDbUrl });
await c.connect();
try {
  await c.query(sql);
  const { rows } = await c.query(
    "select code, status, due_date::text from projects where code like 'DA-2026-%' order by code");
  console.log("Đã nạp dữ liệu mẫu:");
  for (const r of rows) console.log(`  ${r.code}  ${r.status.padEnd(10)} hạn giao ${r.due_date}`);
} finally {
  await c.end();
}
