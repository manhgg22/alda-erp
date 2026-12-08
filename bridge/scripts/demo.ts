// DEMO end-to-end phương án C · Hướng 2 (dữ liệu MẪU — chạy backend/supabase/demo/gobot_seed.sql + erpnext_demo_seed.sql trước)
//
//  1. Đẩy danh mục repo → ERPNext (kho, NCC, vật tư có Heat No., thành phẩm, dự án, BOM nháp)
//  2. Thủ kho lập & ghi sổ phiếu NHẬP từ NCC (có Heat No.)  → Purchase Receipt ERPNext → sổ kho chép về repo
//  3. Phiếu XUẤT sai Heat No.                               → ERPNext từ chối → phiếu quay về Nháp kèm lý do
//  4. Phiếu XUẤT que hàn cho dự án DA-2026-0001             → Stock Entry (Material Issue, gắn Project)
//  5. Phiếu ĐIỀU CHUYỂN thép 14 ly sang kho xưởng            → Stock Entry (Material Transfer)
//  6. Kỹ thuật DUYỆT BOM trong ERPNext (Submit = khoá Rev)   → BOM chép về repo, "phần còn thiếu theo BOM" dùng được
//  7. Work Order cho DA-2026-0001 + phiếu Manufacture        → ERPNext trừ vật tư theo BOM, sổ kho repo tự cập nhật
//  8. KIỂM KÊ lệch 1 mặt bích                                → Stock Entry điều chỉnh
//  9. ĐỐI SOÁT tồn repo ↔ ERPNext
//
// Người dùng repo đăng nhập thật qua Supabase Auth (đi qua RPC + phân quyền như trên web).
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../src/config.js";
import { call, pool } from "../src/db.js";
import { erp, type Doc } from "../src/erp.js";
import { loadCtx } from "../src/handlers.js";
import { runOnce } from "../src/worker.js";

const FE = path.resolve(ROOT, "../frontend/.env.local");
const env = Object.fromEntries(fs.readFileSync(FE, "utf8").split(/\r?\n/).filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const SB = env.VITE_SUPABASE_URL, ANON = env.VITE_SUPABASE_ANON_KEY;
const USER = process.env.DEMO_USER || "admin@alda.vn", PASS = process.env.DEMO_PASS || "MatKhau@123";

const tok = await (await fetch(`${SB}/auth/v1/token?grant_type=password`, {
  method: "POST", headers: { apikey: ANON, "content-type": "application/json" }, body: JSON.stringify({ email: USER, password: PASS }),
})).json();
if (!tok.access_token) throw new Error(`Không đăng nhập được ${USER}: ${tok.msg ?? tok.error_description}`);
const H = { apikey: ANON, authorization: `Bearer ${tok.access_token}`, "content-type": "application/json" };
async function rest<T = any>(p: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(`${SB}/rest/v1/${p}`, { ...init, headers: { ...H, ...(init.headers ?? {}) } });
  const t = await r.text();
  if (!r.ok) throw new Error(JSON.parse(t).message ?? t);
  return (t ? JSON.parse(t) : null) as T;
}
const rpc = <T = any>(fn: string, args: object) => rest<T>(`rpc/${fn}`, { method: "POST", body: JSON.stringify(args) });
const one = async (table: string, q: string) => (await rest<any[]>(`${table}?${q}`))[0];

const ctx = await loadCtx();
const tick = async () => { await runOnce(ctx); };
const title = (s: string) => console.log(`\n━━ ${s}`);

const wh = { nk: (await one("warehouses", "code=eq.KHO%20NK&select=id")).id, xg: (await one("warehouses", "code=eq.KHO%20XG&select=id")).id };
const ncc = (await one("partners_v", "code=eq.MAU-NCC-01&select=id")).id;
const proj = await one("projects", "code=eq.DA-2026-0001&select=id,code,name");
const mats: Record<string, string> = Object.fromEntries((await rest<any[]>("materials?code=like.MAU-VT-*&select=id,code")).map((m) => [m.code, m.id]));

async function stockDoc(kind: "receipt" | "issue" | "transfer", head: Doc, lines: Doc[]) {
  const id = crypto.randomUUID();
  const doc = await rpc("save_stock_draft", { p_id: id, p_head: { doc_type: kind, ...head },
    p_lines: lines.map((l) => ({ id: crypto.randomUUID(), material_id: mats[l.code], qty: l.qty, heat_no: l.heat ?? null, unit_cost: l.cost ?? null })) });
  await rpc("post_stock_doc", { p_doc: id });
  const st = await one("stock_docs", `id=eq.${id}&select=status`);
  console.log(`  ${doc.doc_no}: bấm Ghi sổ → trạng thái "${st.status}"`);
  await tick();
  const after = await one("stock_docs", `id=eq.${id}&select=doc_no,status,erp_doctype,erp_name,erp_error`);
  console.log(after.status === "posted" ? `  ✓ ${after.doc_no} → ERPNext ${after.erp_doctype} ${after.erp_name}` : `  ✗ ${after.doc_no} → "${after.status}": ${after.erp_error}`);
  return after;
}

title("1. Đẩy danh mục repo → ERPNext");
console.log("  xếp hàng:", await call("bridge_enqueue_all"));
await tick();
for (const [e, label] of [["warehouse", "kho"], ["supplier", "NCC"], ["material", "vật tư"], ["product", "thành phẩm"], ["project", "dự án"]] as const)
  console.log(`  ${label}: ${Object.keys(await call<Doc>("bridge_links", e)).length} bản ghi đã liên kết`);
const draftBom = (await erp.list("BOM", { filters: [["item", "=", "MAU-SP-01"]], fields: ["name", "docstatus", "custom_supabase_id"] }))[0];
console.log(`  BOM repo-v1 của MAU-SP-01 → ERPNext ${draftBom?.name} (docstatus ${draftBom?.docstatus} = nháp, chờ kỹ thuật duyệt)`);

title("2. Nhập kho từ NCC (có Heat No. + đơn giá)");
await stockDoc("receipt", { to_warehouse_id: wh.nk, partner_id: ncc, reason: "Nhập thép & vật tư theo PO mẫu", project_id: proj.id }, [
  { code: "MAU-VT-001", qty: 10, heat: "HT-88541", cost: 18_500_000 },
  { code: "MAU-VT-002", qty: 4, heat: "HT-90112", cost: 21_600_000 },
  { code: "MAU-VT-003", qty: 2, cost: 32_000_000 },
  { code: "MAU-VT-004", qty: 8, cost: 450_000 },
  { code: "MAU-VT-005", qty: 10, cost: 380_000 },
  { code: "MAU-VT-006", qty: 100, heat: "E7018-2611", cost: 62_000 },
  { code: "MAU-VT-007", qty: 40, cost: 145_000 },
]);

title("3. Xuất kho ghi SAI Heat No. (ERPNext phải chặn)");
await stockDoc("issue", { from_warehouse_id: wh.nk, reason: "Thử xuất sai Heat" }, [{ code: "MAU-VT-001", qty: 1, heat: "HT-KHONG-CO" }]);

title("4. Xuất que hàn cho dự án DA-2026-0001");
await stockDoc("issue", { from_warehouse_id: wh.nk, project_id: proj.id, reason: "Cấp que hàn tổ hàn 1", receiver_name: "Tổ hàn 1" },
  [{ code: "MAU-VT-006", qty: 5, heat: "E7018-2611" }]);

title("5. Điều chuyển thép 14 ly sang kho xưởng");
await stockDoc("transfer", { from_warehouse_id: wh.nk, to_warehouse_id: wh.xg, reason: "Chuẩn bị cắt chỏm" }, [{ code: "MAU-VT-002", qty: 2, heat: "HT-90112" }]);

title("6. Kỹ thuật duyệt BOM trong ERPNext (Submit = khoá Rev.A)");
const bomDoc = await erp.get("BOM", draftBom.name);
await erp.update("BOM", bomDoc.name, { docstatus: 1 });
await tick();
const bomRow = await one("bom", `erp_name=eq.${encodeURIComponent(bomDoc.name)}&select=version,is_active,erp_status`);
console.log(`  ✓ BOM ${bomDoc.name} đã Submit → repo: version ${bomRow?.version}, hiệu lực=${bomRow?.is_active}`);
const needs = await rest<any[]>(`project_material_needs?project_id=eq.${proj.id}&select=material_id,required_qty,issued_qty`);
const code = (id: string) => Object.entries(mats).find(([, v]) => v === id)?.[0];
console.log("  Nhu cầu vật tư DA-2026-0001 theo BOM (repo đọc từ BOM ERPNext):");
for (const n of needs) console.log(`    ${code(n.material_id)}: cần ${n.required_qty}, đã xuất ${n.issued_qty}`);

title("7. Work Order DA-2026-0001 trong ERPNext → phiếu Manufacture trừ vật tư theo BOM");
const projectErp = (await call<Doc>("bridge_links", "project"))[proj.id];
// Kho thành phẩm do Setup Wizard tạo (tên theo ngôn ngữ hệ thống: "Thành phẩm - ALDA" / "Finished Goods - ALDA")
const fgWh = (await erp.list("Warehouse", { filters: [["company", "=", ctx.company], ["is_group", "=", 0], ["warehouse_name", "in", ["Thành phẩm", "Finished Goods"]]] }))[0]?.name;
const whErp = (await call<Doc>("bridge_links", "warehouse"))[wh.nk];
const wo = await erp.insert("Work Order", {
  production_item: "MAU-SP-01", bom_no: bomDoc.name, qty: 1, company: ctx.company, project: projectErp,
  skip_transfer: 1, source_warehouse: whErp, wip_warehouse: whErp, fg_warehouse: fgWh, docstatus: 1,
});
console.log(`  ✓ Work Order ${wo.name} (dự án ${projectErp})`);
const se = await erp.method<Doc>("erpnext.manufacturing.doctype.work_order.work_order.make_stock_entry", { work_order_id: wo.name, purpose: "Manufacture", qty: 1 });
const mfg = await erp.insert("Stock Entry", { ...se, docstatus: 1 });
console.log(`  ✓ Stock Entry Manufacture ${mfg.name}: trừ ${mfg.items.filter((i: Doc) => i.s_warehouse).length} vật tư, nhập 1 MAU-SP-01 vào kho thành phẩm`);
await tick();

title("8. Kiểm kê KHO NK: mặt bích sổ 4, đếm thực tế 3");
const bal = await rpc<any[]>("stock_snapshot", { p_wh: wh.nk });
const flange = bal.find((r) => r.code === "MAU-VT-004");
const stId = (await rest<any[]>("stocktakes?select=id,doc_no", { method: "POST", headers: { Prefer: "return=representation" },
  body: JSON.stringify({ warehouse_id: wh.nk, counter_name: "Thủ kho (mẫu)", status: "counting", reason: "Kiểm kê demo" }) }))[0];
await rest("stocktake_lines", { method: "POST", body: JSON.stringify({ stocktake_id: stId.id, material_id: mats["MAU-VT-004"], system_qty: flange.on_hand, counted_qty: flange.on_hand - 1 }) });
await rpc("close_stocktake", { p_id: stId.id });
await tick();
const st = await one("stocktakes", `id=eq.${stId.id}&select=doc_no,status,erp_name,erp_error`);
console.log(st.status === "closed" ? `  ✓ ${st.doc_no} → ERPNext Stock Entry ${st.erp_name}` : `  ✗ ${st.doc_no}: ${st.status} ${st.erp_error}`);

title("9. Tồn kho repo (đọc bản sao) ↔ ERPNext Bin");
const repo = await rpc<any[]>("stock_snapshot", { p_wh: null });
const bins = await erp.list("Bin", { fields: ["item_code", "warehouse", "actual_qty", "stock_value"], filters: [["item_code", "like", "MAU-VT-%"]] });
console.log("  Mã          | repo (tồn / giá trị)        | ERPNext (tồn / giá trị)");
for (const r of repo.filter((x) => x.code?.startsWith("MAU-VT-"))) {
  const b = bins.filter((x) => x.item_code === r.code);
  const q = b.reduce((s, x) => s + x.actual_qty, 0), v = b.reduce((s, x) => s + x.stock_value, 0);
  console.log(`  ${r.code.padEnd(11)} | ${String(r.on_hand).padStart(5)} / ${Number(r.stock_value ?? 0).toLocaleString("vi-VN").padStart(15)} ₫ | ${String(q).padStart(5)} / ${v.toLocaleString("vi-VN").padStart(15)} ₫ ${Math.abs(q - r.on_hand) < 1e-6 && Math.abs(v - Number(r.stock_value ?? 0)) < 1 ? "✓" : "✗ LỆCH"}`);
}
await pool.end();
