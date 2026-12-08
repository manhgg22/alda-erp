// Xếp hàng toàn bộ danh mục hiện có (đơn vị, nhóm, kho, đối tác, vật tư, thành phẩm, dự án, BOM nháp) để đẩy sang ERPNext,
// rồi chạy một lượt worker. Dùng khi mới bật cầu nối.
import { call, pool } from "../src/db.js";
import { loadCtx } from "../src/handlers.js";
import { runOnce } from "../src/worker.js";

console.log("Xếp hàng:", await call("bridge_enqueue_all"));
await runOnce(await loadCtx());
await pool.end();
