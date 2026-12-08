// DEMO luồng MUA HÀNG xuyên suốt repo ↔ ERPNext (dữ liệu MẪU; chạy sau `npm run demo` hoặc ít nhất sau erpnext_demo_seed.sql + sync:all)
//
//  1. Mua hàng lập PO (VAT 10% / 8% từng dòng) → gửi duyệt → duyệt 2 cấp (Mua hàng, Quản trị) → "Đã gửi NCC"
//  2. Bridge tạo + submit Purchase Order ERPNext
//  3. Thủ kho chọn PO trên phiếu nhập (KHÔNG thấy giá), nhận một phần + Heat No.  → Purchase Receipt nối PO, PO repo "Nhận một phần"
//  4. Thử nhập vượt số còn lại của PO                                              → repo chặn trước khi gửi ERPNext
//  5. Nhận nốt                                                                     → PO repo "Đã nhận"
//  6. Kế toán lập Purchase Invoice từ các Purchase Receipt trong ERPNext           → công nợ NCC + VAT đầu vào
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../src/config.js";
import { pool } from "../src/db.js";
import { erp, type Doc } from "../src/erp.js";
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
const money = (v: number) => `${Math.round(v).toLocaleString("vi-VN")} ₫`;

const ctx = await loadCtx();
const tick = () => runOnce(ctx);
const buyer = await login("muahang@alda.vn"), admin = await login("admin@alda.vn", "MatKhau@123"), keeper = await login("thukho@alda.vn");

const one = async (q: string) => (await admin.rest<any[]>(q))[0];
const wh = (await one("warehouses?code=eq.KHO%20NK&select=id")).id;
const ncc = (await one("partners_v?code=eq.MAU-NCC-01&select=id")).id;
const mat = async (code: string) => (await one(`materials?code=eq.${code}&select=id`)).id;

title("1. Mua hàng lập PO → gửi duyệt → duyệt 2 cấp → gửi NCC");
const poId = crypto.randomUUID();
const expected = new Date(Date.now() + 7 * 86400000).toLocaleDateString("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" });
const draft = await buyer.rpc("save_purchase_document", { p_kind: "po", p_id: poId, p_submit: true,
  p_head: { supplier_id: ncc, warehouse_id: wh, expected_date: expected, payment_terms: "Chuyển khoản 30 ngày", note: "PO mẫu demo ERPNext" },
  p_lines: [
    { material_id: await mat("MAU-VT-001"), qty: 6, unit_price: 18_200_000, tax_rate: 10 },
    { material_id: await mat("MAU-VT-004"), qty: 10, unit_price: 440_000, tax_rate: 8 },
  ] });
console.log(`  ${draft.code}: tổng ${money(draft.total)} → "${draft.status}"`);
for (const who of [buyer, admin]) {
  // Quyết định gắn với đúng bước duyệt đang hiển thị (chống duyệt nhầm khi bước đã đổi)
  const step = (await who.rest<any[]>(`po_approval_steps?po_id=eq.${poId}&status=eq.pending&order=round.desc,level.asc&limit=1&select=id,role_id`))[0];
  const r = await who.rpc("po_action", { p_id: poId, p_action: "approve", p_expected_step: step.id });
  console.log(`  ${step.role_id} duyệt → "${r.status}"`);
}
await buyer.rpc("po_action", { p_id: poId, p_action: "sent" });
console.log(`  gửi NCC → "sent"`);

title("2. Bridge tạo Purchase Order ERPNext");
await tick();
const poRow = await buyer.rest<any[]>(`purchase_orders_v?id=eq.${poId}&select=code,status,erp_name,erp_error`);
console.log(poRow[0].erp_name ? `  ✓ ${poRow[0].code} → ERPNext ${poRow[0].erp_name}` : `  ✗ ${poRow[0].erp_error}`);
const erpPo = await erp.get("Purchase Order", poRow[0].erp_name);
console.log(`  ERPNext: tiền hàng ${money(erpPo.net_total)} + VAT ${money(erpPo.total_taxes_and_charges)} = ${money(erpPo.grand_total)} · docstatus ${erpPo.docstatus} (1 = đã submit)`);

async function receive(label: string, lines: { code: string; qty: number; heat?: string }[]) {
  const open = (await keeper.rpc<any[]>("po_receivable", { p_po: poId }))[0];
  const id = crypto.randomUUID();
  const body = lines.map((l) => {
    const pl = open.lines.find((x: any) => x.code === l.code);
    return { id: crypto.randomUUID(), material_id: pl.material_id, po_line_id: pl.po_line_id, qty: l.qty, heat_no: l.heat ?? null };
  });
  const doc = await keeper.rpc("save_stock_draft", { p_id: id, p_head: { doc_type: "receipt", to_warehouse_id: wh, po_id: poId, reason: label }, p_lines: body });
  try { await keeper.rpc("post_stock_doc", { p_doc: id }); }
  catch (e) { console.log(`  ✗ ${doc.doc_no} bị chặn: ${(e as Error).message}`); return null; }
  await tick();
  const s = (await keeper.rest<any[]>(`stock_docs?id=eq.${id}&select=doc_no,status,erp_doctype,erp_name,erp_error`))[0];
  const po = (await keeper.rest<any[]>(`purchase_orders_v?id=eq.${poId}&select=status,progress_pct`))[0];
  console.log(s.status === "posted" ? `  ✓ ${s.doc_no} → ${s.erp_doctype} ${s.erp_name} · PO repo "${po.status}" (${po.progress_pct}%)` : `  ✗ ${s.doc_no}: ${s.erp_error}`);
  return s;
}

title("3. Thủ kho nhận một phần theo PO (không thấy giá)");
const open = (await keeper.rpc<any[]>("po_receivable", { p_po: poId }))[0];
console.log(`  PO chờ nhận: ${open.code} · ${open.supplier_name} · ${open.lines.map((l: any) => `${l.code} còn ${l.remaining}`).join(", ")} · có trường giá? ${JSON.stringify(open).includes("price") ? "CÓ ✗" : "không ✓"}`);
const r1 = await receive("Nhận đợt 1 theo PO", [{ code: "MAU-VT-001", qty: 4, heat: "HT-77001" }, { code: "MAU-VT-004", qty: 10 }]);

title("4. Thử nhập vượt PO (MAU-VT-001 còn 2, nhập 3)");
await receive("Nhập vượt", [{ code: "MAU-VT-001", qty: 3, heat: "HT-77002" }]);

title("5. Nhận nốt 2 tấm");
const r2 = await receive("Nhận đợt 2 theo PO", [{ code: "MAU-VT-001", qty: 2, heat: "HT-77002" }]);

title("6. Kế toán lập hoá đơn mua (Purchase Invoice) trong ERPNext");
for (const r of [r1, r2]) {
  if (!r) continue;
  const pi = await erp.method<Doc>("erpnext.stock.doctype.purchase_receipt.purchase_receipt.make_purchase_invoice", { source_name: r.erp_name });
  const saved = await erp.insert("Purchase Invoice", { ...pi, bill_no: `HD-MAU-${r.doc_no}`, bill_date: pi.posting_date, docstatus: 1 });
  console.log(`  ✓ ${saved.name} từ ${r.erp_name}: ${money(saved.net_total)} + VAT ${money(saved.total_taxes_and_charges)} = ${money(saved.grand_total)} · còn nợ NCC ${money(saved.outstanding_amount)}`);
}
const after = await erp.get("Purchase Order", erpPo.name);
console.log(`  PO ERPNext ${after.name}: đã nhận ${after.per_received}% · đã lập hoá đơn ${after.per_billed}% · "${after.status}"`);
await pool.end();
