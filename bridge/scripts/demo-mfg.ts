// DEMO luồng KỸ THUẬT → XƯỞNG xuyên suốt repo ↔ ERPNext (dữ liệu MẪU; chạy sau `npm run demo`)
//
//  1. Kỹ thuật soạn BOM Rev mới cho MAU-SP-04 + chọn quy trình công đoạn → gửi duyệt
//  2. Quản trị duyệt → bridge tạo + submit BOM ERPNext (có công đoạn) → bản repo có hiệu lực, BOM cũ hết hiệu lực
//  3. Kỹ thuật tạo Lệnh sản xuất từ dự án DA-2026-0004 → phát hành → Work Order ERPNext + Job Card từng công đoạn
//  4. Kiểm tra thiếu vật tư; Thủ kho lập phiếu cấp vật tư (điền Heat No.) → Material Transfer for Manufacture
//  5. Quản đốc báo từng công đoạn trên điện thoại (Job Card time log) — thử báo sai thứ tự → bị chặn
//  6. Hoàn thành → Stock Entry Manufacture: trừ vật tư ở xưởng (đúng Heat), nhập 1 bình vào Kho thành phẩm
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../src/config.js";
import { pool } from "../src/db.js";
import { erp } from "../src/erp.js";
import { loadCtx } from "../src/handlers.js";
import { runOnce } from "../src/worker.js";

const env = Object.fromEntries(fs.readFileSync(path.resolve(ROOT, "../frontend/.env.local"), "utf8").split(/\r?\n/)
  .filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const SB = env.VITE_SUPABASE_URL, ANON = env.VITE_SUPABASE_ANON_KEY;

async function login(email: string, password = "Test@12345") {
  const t = await (await fetch(`${SB}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: ANON, "content-type": "application/json" },
    body: JSON.stringify({ email, password }) })).json();
  if (!t.access_token) throw new Error(`Không đăng nhập được ${email}`);
  const H = { apikey: ANON, authorization: `Bearer ${t.access_token}`, "content-type": "application/json" };
  const rest = async <T = any>(p: string, init: RequestInit = {}): Promise<T> => {
    const r = await fetch(`${SB}/rest/v1/${p}`, { ...init, headers: { ...H, ...(init.headers ?? {}) } });
    const txt = await r.text();
    if (!r.ok) throw new Error(JSON.parse(txt).message ?? txt);
    return (txt ? JSON.parse(txt) : null) as T;
  };
  return { rest, rpc: <T = any>(fn: string, args: object) => rest<T>(`rpc/${fn}`, { method: "POST", body: JSON.stringify(args) }) };
}
const title = (s: string) => console.log(`\n━━ ${s}`);
const ctx = await loadCtx();
const tick = async (n = 1) => { for (let i = 0; i < n; i++) await runOnce(ctx); };

const eng = await login("kythuat@alda.vn"), admin = await login("admin@alda.vn", "MatKhau@123"),
  keeper = await login("thukho@alda.vn"), foreman = await login("sanxuat@alda.vn");
const one = async (q: string) => (await admin.rest<any[]>(q))[0];
const mat = async (code: string) => (await one(`materials?code=eq.${code}&select=id`)).id;
const product = await one("products?code=eq.MAU-SP-04&select=id,code,name");
const project = await one("projects?code=eq.DA-2026-0004&select=id,code,name,qty");
const routing = await one(`routings?name=eq.${encodeURIComponent("Quy trình Bình khí nén 5000L")}&select=id,name`);

title("1. Kỹ thuật soạn BOM cho MAU-SP-04 + quy trình công đoạn → gửi duyệt");
const items = [["MAU-VT-001", 4], ["MAU-VT-002", 1], ["MAU-VT-004", 6], ["MAU-VT-005", 3], ["MAU-VT-006", 15], ["MAU-VT-007", 8]] as const;
const draft = await eng.rpc("bom_save", { p_id: null, p_head: { product_id: product.id, routing_id: routing.id, qty: 1, note: "BOM mẫu demo" },
  p_items: await Promise.all(items.map(async ([c, q]) => ({ material_id: await mat(c), qty: q }))) });
console.log(`  ${product.code} ${draft.version}: ${items.length} vật tư · ${routing.name}`);
try { await eng.rpc("bom_action", { p_id: draft.id, p_action: "approve" }); console.log("  ✗ Kỹ thuật tự duyệt được!"); }
catch (e) { console.log(`  ✓ Kỹ thuật không tự duyệt được: ${(e as Error).message}`); }
await eng.rpc("bom_action", { p_id: draft.id, p_action: "submit" });
console.log(`  gửi duyệt → "pending"`);

title("2. Quản trị duyệt → ERPNext BOM có công đoạn");
await admin.rpc("bom_action", { p_id: draft.id, p_action: "approve" });
await tick();
const bom = await one(`bom?id=eq.${draft.id}&select=version,status,is_active,erp_name,erp_error`);
console.log(bom.erp_name ? `  ✓ ${bom.version} → ERPNext ${bom.erp_name} · hiệu lực=${bom.is_active}` : `  ✗ ${bom.erp_error}`);
const erpBom = await erp.get("BOM", bom.erp_name);
console.log(`  ERPNext: ${erpBom.items.length} vật tư, ${erpBom.operations.length} công đoạn, giá vốn vật tư ${Math.round(erpBom.raw_material_cost).toLocaleString("vi-VN")} ₫ + công ${Math.round(erpBom.operating_cost).toLocaleString("vi-VN")} ₫`);
try { await eng.rpc("bom_save", { p_id: draft.id, p_head: { qty: 2 }, p_items: null }); console.log("  ✗ sửa được BOM đã duyệt!"); }
catch (e) { console.log(`  ✓ BOM đã duyệt bị khoá: ${(e as Error).message.slice(0, 80)}…`); }

title("3. Lệnh sản xuất từ dự án DA-2026-0004 → phát hành");
const wo = await eng.rpc("wo_save", { p_id: null, p_head: { project_id: project.id, qty: 1, note: "Lệnh mẫu demo" } });
await eng.rpc("wo_action", { p_id: wo.id, p_action: "release" });
await tick();
let w = await one(`work_orders_v?id=eq.${wo.id}&select=code,status,erp_name,erp_error,ops_total,planned_hours,bom_version`);
console.log(w.erp_name ? `  ✓ ${w.code} (BOM ${w.bom_version}) → ERPNext ${w.erp_name} · ${w.ops_total} phiếu công đoạn · ${(+w.planned_hours).toFixed(1)} giờ chuẩn` : `  ✗ ${w.erp_error}`);

title("4. Thiếu vật tư? → Thủ kho cấp vật tư theo Heat");
const short = await eng.rpc<any[]>("wo_shortage", { p_wo: wo.id });
for (const s of short) console.log(`  ${s.code.padEnd(11)} cần ${String(s.need).padStart(4)} ${s.unit.padEnd(4)} tồn ${String(s.on_hand).padStart(4)} ${s.short > 0 ? `→ THIẾU ${s.short}` : "✓"}`);
const docId = await keeper.rpc<string>("wo_issue_draft", { p_wo: wo.id });
const lines = await keeper.rest<any[]>(`stock_doc_lines?doc_id=eq.${docId}&select=id,material_id,qty,materials(code)`);
// Thủ kho chọn Heat còn đủ tồn trong kho nguồn (sổ Heat trên web = bản sao ERPNext)
const heatRows = await keeper.rest<any[]>(`stock_ledger?select=heat_no,qty,materials(code),warehouses!inner(code)&warehouses.code=eq.KHO%20NK&heat_no=not.is.null`);
const heatBal = new Map<string, number>();
for (const r of heatRows) heatBal.set(`${r.materials.code}|${r.heat_no}`, (heatBal.get(`${r.materials.code}|${r.heat_no}`) ?? 0) + Number(r.qty));
const pickHeat = (code: string, qty: number) => [...heatBal].filter(([k, v]) => k.startsWith(code + "|") && v >= qty).sort((a, b) => a[1] - b[1])[0]?.[0].split("|")[1];
const heat: Record<string, string | undefined> = Object.fromEntries(lines.map((l) => [l.materials.code, pickHeat(l.materials.code, Number(l.qty))]));
const doc = (await keeper.rest<any[]>(`stock_docs?id=eq.${docId}&select=doc_no,doc_type,from_warehouse_id,to_warehouse_id,project_id,reason,updated_at`))[0];
await keeper.rpc("save_stock_draft", { p_id: docId, p_head: { ...doc, work_order_id: undefined }, p_expected_updated_at: doc.updated_at,
  p_lines: lines.map((l) => ({ id: l.id, material_id: l.material_id, qty: l.qty, heat_no: heat[l.materials.code] ?? null })) });
await keeper.rpc("post_stock_doc", { p_doc: docId });
await tick();
const sd = (await keeper.rest<any[]>(`stock_docs?id=eq.${docId}&select=doc_no,status,erp_name,erp_error`))[0];
w = await one(`work_orders_v?id=eq.${wo.id}&select=status,transferred_qty`);
console.log(sd.status === "posted" ? `  ✓ ${sd.doc_no} → Stock Entry ${sd.erp_name} (Material Transfer for Manufacture) · đã cấp ${w.transferred_qty} bộ · lệnh "${w.status}"` : `  ✗ ${sd.doc_no}: ${sd.erp_error}`);

title("5. Quản đốc báo công đoạn trên điện thoại");
const jobs = await foreman.rest<any[]>(`job_cards?work_order_id=eq.${wo.id}&order=seq&select=id,seq,operation,workstation,planned_hours`);
try { await foreman.rpc("job_report", { p_job: jobs[2].id, p_from: new Date(Date.now() - 3600e3).toISOString(), p_to: new Date().toISOString(), p_qty: 1 }); console.log("  ✗ báo sai thứ tự vẫn được!"); }
catch (e) { console.log(`  ✓ Báo "${jobs[2].operation}" trước khi xong công đoạn 1 → chặn: ${(e as Error).message}`); }
let t = Date.now() - jobs.reduce((s, j) => s + Math.max(0.2, +j.planned_hours), 0) * 1.3 * 3600e3 - 3600e3;
for (const j of jobs) {
  const h = Math.max(0.2, +j.planned_hours) * (0.9 + Math.random() * 0.25);   // giờ thực tế ±
  await foreman.rpc("job_report", { p_job: j.id, p_from: new Date(t).toISOString(), p_to: new Date(t + h * 3600e3).toISOString(), p_qty: 1, p_workers: 2 });
  t += h * 3600e3 + 60e3;
  await tick();
  const jc = (await foreman.rest<any[]>(`job_cards?id=eq.${j.id}&select=status,actual_hours,erp_name`))[0];
  console.log(`  ${String(j.seq).padStart(2)}. ${j.operation.padEnd(28)} ${j.workstation.padEnd(24)} chuẩn ${(+j.planned_hours).toFixed(1)}h · thực ${(+jc.actual_hours).toFixed(1)}h · ${jc.status} (${jc.erp_name})`);
}

title("6. Hoàn thành → nhập kho thành phẩm");
await foreman.rpc("wo_complete", { p_wo: wo.id, p_qty: 1 });
await tick(2);
const c = (await foreman.rest<any[]>(`wo_completions?work_order_id=eq.${wo.id}&select=status,erp_name,erp_error`))[0];
w = await one(`work_orders_v?id=eq.${wo.id}&select=code,status,produced_qty`);
console.log(c.status === "posted" ? `  ✓ Stock Entry Manufacture ${c.erp_name} · ${w.code} "${w.status}" · đã sản xuất ${w.produced_qty}` : `  ✗ ${c.erp_error}`);
const fg = await admin.rest<any[]>(`product_stock?code=eq.MAU-SP-04&select=warehouse_code,on_hand,stock_value`);
for (const f of fg) console.log(`  Tồn thành phẩm MAU-SP-04 @ ${f.warehouse_code}: ${f.on_hand} · giá vốn ${Math.round(f.stock_value).toLocaleString("vi-VN")} ₫`);
const used = await admin.rest<any[]>(`stock_ledger?erp_voucher_no=eq.${c.erp_name}&select=qty,heat_no,materials(code),warehouses(code)`);
console.log(`  Vật tư trừ ở xưởng: ${used.map((u) => `${u.materials.code}${u.heat_no ? `[${u.heat_no}]` : ""} ${u.qty}`).join(", ")}`);
const step = await admin.rest<any[]>(`project_steps?project_id=eq.${project.id}&name=ilike.T8*&select=name,progress`);
if (step[0]) console.log(`  Dự án ${project.code}: mốc "${step[0].name}" = ${step[0].progress}%`);
await pool.end();
