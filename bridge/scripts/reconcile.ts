// Đối soát: tồn trong bản sao Supabase (stock_ledger) phải khớp Bin của ERPNext cho từng vật tư × kho.
import { call, pool } from "../src/db.js";
import { erp } from "../src/erp.js";

type Row = { item_code: string; warehouse: string; qty: number };
const mine = await call<Row[]>("bridge_balances");
const key = (r: { item_code: string; warehouse: string }) => `${r.item_code}@@${r.warehouse}`;
const local = new Map(mine.map((r) => [key(r), Number(r.qty)]));
const bins = await erp.list("Bin", { fields: ["item_code", "warehouse", "actual_qty"], filters: [["actual_qty", "!=", 0]] });
// Chỉ so vật tư (thành phẩm/kho chỉ có trong ERPNext thì repo không giữ bản sao — đúng thiết kế)
const items = new Set(Object.values(await call<Record<string, string>>("bridge_links", "material")));
const whs = new Set(Object.values(await call<Record<string, string>>("bridge_links", "warehouse")));
const remote = new Map(bins.filter((b) => items.has(b.item_code) && whs.has(b.warehouse)).map((b) => [key(b as Row), Number(b.actual_qty)]));
let bad = 0;
for (const k of new Set([...local.keys(), ...remote.keys()])) {
  const a = local.get(k) ?? 0, b = remote.get(k) ?? 0;
  if (Math.abs(a - b) > 1e-6) { bad++; console.log(`✗ ${k.replace("@@", " @ ")}: repo ${a} ≠ ERPNext ${b}`); }
}
console.log(bad ? `${bad} chỗ lệch` : `✓ Khớp ${remote.size} cặp vật tư × kho giữa repo và ERPNext`);
await pool.end();
process.exitCode = bad ? 1 : 0;
