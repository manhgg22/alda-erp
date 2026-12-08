import pg from "pg";
import { config } from "./config.js";

// Kết nối bằng role `gobot`: role này chỉ có quyền EXECUTE các hàm gobot_*,
// không đọc trực tiếp được bảng nào → bot chỉ thấy đúng dữ liệu các hàm đó trả ra.
export const pool = new pg.Pool({ ...config.db, max: 2, idleTimeoutMillis: 30_000 });

pool.on("error", (e) => console.error("[db] lỗi kết nối:", e.message));

export async function callJson<T>(fn: string, args: unknown[] = []): Promise<T> {
  const params = args.map((_, i) => `$${i + 1}`).join(", ");
  const { rows } = await pool.query(`select ${fn}(${params}) as r`, args);
  return rows[0]?.r as T;
}
