// Đẩy lại các việc đồng bộ từng lỗi (danh mục, PO) rồi chạy một lượt. Dùng sau khi đã sửa nguyên nhân bên ERPNext.
//   npm run retry            (tất cả)     npm run retry -- purchase_order
import { call, pool } from "../src/db.js";
import { loadCtx } from "../src/handlers.js";
import { runOnce } from "../src/worker.js";

console.log(await call("bridge_requeue_failed", process.argv[2] ?? null));
await runOnce(await loadCtx());
await pool.end();
