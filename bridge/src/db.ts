import pg from "pg";
import { config } from "./config.js";

// Role alda_bridge chỉ có EXECUTE trên các hàm bridge_* (xem migration 20261209000100_erpnext_bridge.sql)
export const pool = new pg.Pool({ ...config.db, max: 3, idleTimeoutMillis: 30_000 });
pool.on("error", (e) => console.error("[db] lỗi kết nối:", e.message));

export async function call<T = unknown>(fn: string, ...args: unknown[]): Promise<T> {
  const params = args.map((_, i) => `$${i + 1}`).join(", ");
  const { rows } = await pool.query(`select ${fn}(${params}) as r`, args.map((a) => (a !== null && typeof a === "object" ? JSON.stringify(a) : a)));
  return rows[0]?.r as T;
}
