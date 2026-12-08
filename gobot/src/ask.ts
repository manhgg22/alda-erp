// Hỏi GoBot từ dòng lệnh (không cần Zalo) — dùng để kiểm tra phần ERP:
//   npm run ask -- "DA-2026-0001 đến đâu rồi?"
import { answer } from "./router.js";
import { pool } from "./db.js";

const q = process.argv.slice(2).join(" ").trim() || "help";
try {
  console.log(`> ${q}\n`);
  console.log(await answer(q));
} catch (e) {
  console.error("Lỗi:", (e as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
