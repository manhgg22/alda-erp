// DEMO TÀI CHÍNH – KẾ TOÁN xuyên suốt repo ↔ ERPNext (dữ liệu MẪU; chạy sau demo.ts / demo-po.ts / demo-mfg.ts).
// Chạy lại được: bước đã làm thì báo "đã có" và đi tiếp.
//
//  1. Kế hoạch thu 3 đợt cho DA-2026-0004 (đợt đến hạn theo mốc T) + đơn giá giờ công mẫu
//  2. Hoá đơn đợt 1 → Sales Invoice; thu một phần → công nợ còn lại; chặn lập / thu vượt
//  3. Tạm ứng đợt 2 (chưa có hoá đơn) → xuất hoá đơn đợt 2 tự cấn tạm ứng; thử huỷ một phiếu thu
//  4. Hoá đơn từ Đơn bán / Phiếu giao (ERPNext) và hoá đơn nhập tay
//  5. Hoá đơn mua từ phiếu nhận hàng chưa lập hoá đơn + trả tiền NCC
//  6. Công nợ theo tuổi nợ · Lãi lỗ theo mã đơn · Phân quyền
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../src/config.js";
import { call, pool } from "../src/db.js";
import { erp, type Doc } from "../src/erp.js";
import { mirrorFinance } from "../src/finance.js";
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
type User = Awaited<ReturnType<typeof login>>;

let failures = 0;
const title = (s: string) => console.log(`\n━━ ${s}`);
const ok = (s: string) => console.log(`  ✓ ${s}`);
const bad = (s: string) => { failures++; console.log(`  ✗ ${s}`); };
const info = (s: string) => console.log(`    ${s}`);
const money = (v: unknown) => `${Math.round(Number(v ?? 0)).toLocaleString("vi-VN")} ₫`;
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" });
const plus = (d: number) => new Date(Date.now() + d * 86400000).toLocaleDateString("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" });
async function rejected(label: string, fn: () => Promise<unknown>) {
  try { await fn(); bad(`${label} — KHÔNG bị chặn`); }
  catch (e) { ok(`${label} → bị chặn: ${(e as Error).message}`); }
}

const ctx = await loadCtx();
const acc = await login("ketoan@alda.vn");

/** Chạy bridge tới khi chứng từ rời trạng thái chờ; trả về bản ghi. */
async function settle(table: "fin_invoices" | "fin_payments", id: string): Promise<any> {
  const action = table === "fin_invoices" ? "fin_invoice_action" : "fin_payment_action";
  for (let i = 0; i < 4; i++) {
    await runOnce(ctx);
    const row = (await acc.rest<any[]>(`${table}?id=eq.${id}&select=*`))[0];
    if (row.status === "failed" && String(row.erp_error).includes("chưa hỗ trợ")) { await acc.rpc(action, { p_id: id, p_action: "retry" }); continue; }
    if (!["posting", "cancelling"].includes(row.status)) return row;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return (await acc.rest<any[]>(`${table}?id=eq.${id}&select=*`))[0];
}
async function invoice(label: string, p: Doc) {
  const row = await acc.rpc("fin_invoice_create", { p });
  const r = await settle("fin_invoices", row.id);
  if (r.status !== "submitted") { bad(`${label}: ${r.status} ${r.erp_error ?? ""}`); return null; }
  const m = (await acc.rest<any[]>(`fin_erp_invoices?erp_name=eq.${r.erp_name}&select=net_total,tax_total,grand_total,outstanding`))[0];
  ok(`${label}: ${r.code} → ERPNext ${r.erp_name} · ${money(m.net_total)} + VAT ${money(m.tax_total)} = ${money(m.grand_total)} · còn phải ${r.kind === "sales" ? "thu" : "trả"} ${money(m.outstanding)}`);
  return { ...r, ...m };
}
async function payment(label: string, p: Doc, allocations: Doc[] = []) {
  const row = await acc.rpc("fin_payment_create", { p, p_allocations: allocations });
  const r = await settle("fin_payments", row.id);
  if (r.status !== "posted") { bad(`${label}: ${r.status} ${r.erp_error ?? ""}`); return null; }
  ok(`${label}: ${r.code} → ERPNext ${r.erp_name} · ${money(r.amount)} (${r.method === "bank" ? "chuyển khoản" : "tiền mặt"})`);
  return r;
}
const schedule = (project: string) => acc.rpc<any[]>("fin_schedule", { p_project: project }).then((r) => r.sort((a, b) => a.seq - b.seq));
const printPlan = (rows: any[]) => rows.forEach((t) =>
  info(`Đợt ${t.seq} ${t.name.padEnd(30)} ${money(t.amount).padStart(15)} · ${t.milestone ?? "—"}${t.reached ? " (đã đạt)" : ""} · hạn ${t.effective_due ?? "chờ mốc"} · hoá đơn ${money(t.billed)} · đã thu ${money(t.collected)} · ${t.state}`));

title("0. Chép số liệu ERPNext hiện có về web (mirrorFinance)");
console.log("  ", JSON.stringify(await mirrorFinance()));

const lk = await acc.rpc<any>("fin_lookups", {});
const prj4 = lk.projects.find((p: any) => p.code === "DA-2026-0004");
const prj5 = lk.projects.find((p: any) => p.code === "DA-2026-0005");

title("1. Đơn giá giờ công mẫu + kế hoạch thu 3 đợt cho DA-2026-0004");
const rates = await acc.rpc<any[]>("fin_rate_list", {});
for (const r of rates) if (!Number(r.rate)) await acc.rpc("fin_set_hour_rate", { p_workstation: r.workstation_id, p_rate: 120_000 });
ok(`${rates.length} trạm có đơn giá giờ công (mẫu 120.000 ₫/giờ nếu chưa đặt)`);
let plan = await schedule(prj4.id);
if (!plan.length) {
  await acc.rpc("fin_plan_save", { p_project: prj4.id, p_terms: [
    { name: "Tạm ứng khi ký hợp đồng", percent: 25, amount: 137_500_000, milestone: "T2", due_date: today, condition: "Đặt cọc 25% (mẫu)" },
    { name: "Thanh toán trước khi giao", percent: 65, amount: 357_500_000, milestone: "T8", due_days: 3, condition: "Gia công xong, trước khi xuất xưởng" },
    { name: "Giữ lại sau nghiệm thu", percent: 10, amount: 55_000_000, milestone: "T9", due_days: 30, condition: "30 ngày sau bàn giao" },
  ] });
  plan = await schedule(prj4.id);
  ok("Đã lập kế hoạch thu 3 đợt, tổng 550.000.000 ₫ (gồm VAT 10%)");
} else ok("Kế hoạch thu đã có từ lần chạy trước");
printPlan(plan);
const [t1, t2, t3] = plan;
const noti = await acc.rest<any[]>(`notifications?title=ilike.*DA-2026-0004*&select=title,body&order=id.desc&limit=3`);
noti.length ? noti.forEach((n) => ok(`Nhắc kế toán: ${n.title} — ${n.body}`)) : bad("Không có thông báo đến hạn");
await rejected("Lập kế hoạch tổng tỷ lệ > 100%", () => acc.rpc("fin_plan_save", { p_project: prj5.id, p_terms: [
  { name: "A", percent: 60, amount: 1, due_date: today }, { name: "B", percent: 60, amount: 1, due_date: today }] }));

title("2. Hoá đơn đợt 1 → thu một phần → công nợ còn lại");
let si1 = (await acc.rest<any[]>(`fin_invoices?term_id=eq.${t1.id}&status=eq.submitted&select=*`))[0];
if (!si1) si1 = await invoice("Hoá đơn đợt 1", { source: "term", term_id: t1.id, due_date: plus(7) });
else ok(`Đợt 1 đã có hoá đơn ${si1.erp_name}`);
await rejected("Lập thêm hoá đơn cho đợt 1 (đã đủ)", () => acc.rpc("fin_invoice_create", { p: { source: "term", term_id: t1.id } }));
const open1 = (await acc.rest<any[]>(`fin_erp_invoices?erp_name=eq.${si1.erp_name}&select=outstanding`))[0];
if (Number(open1.outstanding) > 100_000_000) {
  await rejected("Thu vượt số còn nợ của hoá đơn", () => acc.rpc("fin_payment_create", { p: { direction: "receive", amount: 200_000_000, method: "bank", reference_no: "GD-MAU-X" },
    p_allocations: [{ erp_invoice: si1.erp_name, amount: 200_000_000 }] }));
  await payment("Khách trả một phần đợt 1", { direction: "receive", amount: 100_000_000, method: "bank", reference_no: "GD-MAU-0001" },
    [{ erp_invoice: si1.erp_name, amount: 100_000_000 }]);
} else ok(`Đợt 1 đã thu, còn nợ ${money(open1.outstanding)}`);
printPlan((await schedule(prj4.id)).slice(0, 1));

title("3. Tạm ứng đợt 2 (chưa có hoá đơn) → hoá đơn đợt 2 tự cấn tạm ứng");
const adv = (await acc.rest<any[]>(`fin_payments?term_id=eq.${t2.id}&status=eq.posted&select=erp_name`))[0];
if (!adv) await payment("Thu tạm ứng đợt 2", { direction: "receive", term_id: t2.id, amount: 200_000_000, method: "bank", reference_no: "GD-MAU-0002" });
else ok(`Đã có phiếu tạm ứng ${adv.erp_name}`);
await rejected("Thu vượt số tiền của đợt 2", () => acc.rpc("fin_payment_create", { p: { direction: "receive", term_id: t2.id, amount: 200_000_000, method: "bank", reference_no: "GD-MAU-X" } }));
let si2 = (await acc.rest<any[]>(`fin_invoices?term_id=eq.${t2.id}&status=eq.submitted&select=*`))[0];
if (!si2) {
  si2 = await invoice("Hoá đơn đợt 2", { source: "term", term_id: t2.id, due_date: plus(3) });
  if (si2) Math.abs(Number(si2.outstanding) - 157_500_000) < 1 ? ok("Tạm ứng 200.000.000 ₫ đã cấn vào hoá đơn (còn 157.500.000 ₫)") : bad(`Cấn tạm ứng sai: còn ${money(si2.outstanding)}`);
} else ok(`Đợt 2 đã có hoá đơn ${si2.erp_name}`);
const p2 = (await schedule(prj4.id))[1];
Math.abs(Number(p2.collected) - 200_000_000) < 1 ? ok(`Đợt 2 vẫn ghi nhận đã thu ${money(p2.collected)} sau khi cấn (không tính hai lần)`) : bad(`Đợt 2 đã thu sai: ${money(p2.collected)}`);

const before = Number((await schedule(prj4.id))[2].collected);
const small = await payment("Thu tiền mặt thử cho đợt 3 (sẽ huỷ)", { direction: "receive", term_id: t3.id, amount: 1_000_000, method: "cash" });
if (small) {
  await acc.rpc("fin_payment_action", { p_id: small.id, p_action: "cancel" });
  const c = await settle("fin_payments", small.id);
  const after = Number((await schedule(prj4.id))[2].collected);
  c.status === "cancelled" && after === before ? ok(`Huỷ ${small.code}: ERPNext huỷ Payment Entry, đợt 3 trở lại ${money(after)}`) : bad(`Huỷ phiếu: ${c.status} ${c.erp_error ?? ""}`);
}

title("4. Hoá đơn từ Đơn bán / Phiếu giao ERPNext + hoá đơn nhập tay (DA-2026-0005)");
const manual = (await acc.rest<any[]>(`fin_invoices?project_id=eq.${prj5.id}&source=eq.manual&status=eq.submitted&select=erp_name`))[0];
if (!manual) await invoice("Hoá đơn nhập tay (vận chuyển, lắp đặt mẫu)", { source: "manual", party_id: prj5.customer_id, project_id: prj5.id,
  posting_date: plus(-45), due_date: plus(-38),
  lines: [{ description: "Vận chuyển bình đến công trình (mẫu)", qty: 1, rate: 4_000_000, vat_rate: 8 }, { description: "Công lắp đặt (mẫu)", qty: 2, rate: 1_500_000, vat_rate: 10 }] });
else ok(`Đã có hoá đơn nhập tay ${manual.erp_name}`);

// Đơn bán / phiếu giao mẫu tạo thẳng trong ERPNext (không đụng chứng từ của phân hệ Bán hàng)
const customer5 = (await call<Record<string, string>>("bridge_links", "customer"))[prj5.customer_id];
const project5 = (await call<Record<string, string>>("bridge_links", "project"))[prj5.id];
const svc = "ALDA-BAN-KHAC";
if (!(await erp.tryGet("Item", svc))) await erp.insert("Item", { item_code: svc, item_name: "Hàng hoá / dịch vụ khác", item_group: ctx.productGroup, stock_uom: "Nos", is_stock_item: 0 });
for (const [doctype, source, tag, rate] of [["Sales Order", "sales_order", "MAU-FIN-SO", 6_000_000], ["Delivery Note", "delivery_note", "MAU-FIN-DN", 2_500_000]] as const) {
  const have = (await erp.list(doctype, { filters: [["po_no", "=", tag], ["docstatus", "=", 1]], fields: ["name", "per_billed"], limit: 1 }))[0];
  const name = have?.name ?? (await erp.insert(doctype, { customer: customer5, company: ctx.company, project: project5, po_no: tag, docstatus: 1,
    ...(doctype === "Sales Order" ? { delivery_date: plus(7), transaction_date: today } : {}),
    items: [{ item_code: svc, qty: 1, rate, project: project5, ...(doctype === "Sales Order" ? { delivery_date: plus(7) } : {}) }] })).name;
  await mirrorFinance();
  const waiting = (await acc.rpc<any[]>("fin_billables", { p_doctype: doctype })).find((b) => b.erp_name === name);
  if (waiting) {
    await invoice(`Hoá đơn từ ${doctype} ${name}`, { source, source_ref: name, due_date: plus(15) });
    (await acc.rpc<any[]>("fin_billables", { p_doctype: doctype })).some((b) => b.erp_name === name)
      ? bad(`${name} vẫn nằm trong danh sách chờ lập hoá đơn`) : ok(`${name} đã ra khỏi danh sách chờ lập hoá đơn`);
  } else ok(`${doctype} ${name} đã lập hoá đơn từ trước`);
}

title("5. Hoá đơn mua từ phiếu nhận hàng chưa lập hoá đơn + trả tiền NCC");
let receipts = await acc.rpc<any[]>("fin_billables", { p_doctype: "Purchase Receipt" });
receipts.forEach((r) => info(`${r.erp_name} · ${r.party_name} · ${r.doc_no ?? "—"} ${r.po_code ?? ""} · ${r.project_code ?? "không mã đơn"} · ${money(r.grand_total)} · đã lập ${r.per_billed}%`));
let pi: any = null;
if (receipts.length) {
  const r = receipts[0];
  const billNo = `HD-MAU-FIN-${r.erp_name.slice(-5)}`;
  await rejected("Lập hoá đơn mua thiếu số hoá đơn NCC", () => acc.rpc("fin_invoice_create", { p: { source: "purchase_receipt", source_ref: r.erp_name } }));
  pi = await invoice(`Hoá đơn mua từ ${r.erp_name}`, { source: "purchase_receipt", source_ref: r.erp_name, bill_no: billNo, bill_date: today, due_date: plus(30) });
  if (pi) await rejected("Nhập trùng số hoá đơn NCC / lập lại cùng phiếu nhận", () => acc.rpc("fin_invoice_create", { p: { source: "purchase_receipt", source_ref: r.erp_name, bill_no: billNo, bill_date: today } }));
} else {
  ok("Không còn phiếu nhận chờ lập hoá đơn (đã làm ở lần chạy trước) — dùng hoá đơn mua còn nợ");
}
pi ??= (await acc.rest<any[]>(`fin_erp_invoices?kind=eq.purchase&docstatus=eq.1&outstanding=gt.0&order=erp_name&limit=1&select=erp_name,outstanding,grand_total`))[0];
if (pi) {
  const out = Number((await acc.rest<any[]>(`fin_erp_invoices?erp_name=eq.${pi.erp_name}&select=outstanding`))[0].outstanding);
  await rejected("Trả NCC vượt số còn nợ", () => acc.rpc("fin_payment_create", { p: { direction: "pay", amount: out + 1000, method: "bank", reference_no: "UNC-MAU-X" },
    p_allocations: [{ erp_invoice: pi.erp_name, amount: out + 1000 }] }));
  const part = Math.round(out / 2);
  await payment(`Trả NCC một nửa hoá đơn ${pi.erp_name}`, { direction: "pay", amount: part, method: "bank", reference_no: "UNC-MAU-0001" }, [{ erp_invoice: pi.erp_name, amount: part }]);
  const left = (await acc.rest<any[]>(`fin_erp_invoices?erp_name=eq.${pi.erp_name}&select=outstanding`))[0];
  Math.abs(Number(left.outstanding) - (out - part)) < 1 ? ok(`Còn phải trả ${money(left.outstanding)}`) : bad(`Số còn lại sai: ${money(left.outstanding)}`);
}

title("6. Công nợ theo tuổi nợ");
await mirrorFinance();
const BUCKETS = [["current", "Chưa đến hạn"], ["d30", "1–30"], ["d60", "31–60"], ["d90", "61–90"], ["d90p", ">90"]] as const;
for (const [kind, label] of [["sales", "PHẢI THU"], ["purchase", "PHẢI TRẢ"]] as const) {
  const a = await acc.rpc<any>("fin_aging", { p_kind: kind });
  const sum = a.items.reduce((s: number, i: any) => s + Number(i.outstanding), 0);
  console.log(`  ${label}: ${money(sum)} · ${a.items.length} hoá đơn · ${BUCKETS.map(([k, n]) => `${n}: ${money(a.items.filter((i: any) => i.bucket === k).reduce((s: number, i: any) => s + Number(i.outstanding), 0))}`).join(" | ")}`);
  const byParty = new Map<string, number>();
  for (const i of a.items) byParty.set(`${i.party_name} · ${i.project_code ?? "không mã đơn"}`, (byParty.get(`${i.party_name} · ${i.project_code ?? "không mã đơn"}`) ?? 0) + Number(i.outstanding));
  for (const [k, v] of byParty) info(`${k}: ${money(v)}`);
  if (a.advances.length) info(`Trả trước chưa cấn trừ: ${money(a.advances.reduce((s: number, x: any) => s + Number(x.amount), 0))}`);
}

title("7. Lãi lỗ theo mã đơn — DA-2026-0004");
const pnl = await acc.rpc<any>("fin_project_pnl", { p_project: prj4.id });
const s = pnl.summary;
console.log(`  ${pnl.project.code} · ${pnl.project.name} (BOM ${pnl.project.bom_version ?? "—"})`);
for (const [k, v] of [["Giá trị hợp đồng (chưa VAT)", s.contract_net], ["Doanh thu đã xuất hoá đơn", s.revenue], ["Vật tư tiêu hao", s.material], ["Nhân công + máy", s.labor],
  ["Chi phí phát sinh", s.other], ["Mua ngoài không qua kho", s.services], ["Thành phẩm lấy từ tồn kho", s.fg_extra], ["TỔNG GIÁ VỐN", s.total_cost], ["Lãi gộp hiện tại", s.profit],
  ["Lãi dự kiến cả đơn", s.expected_profit], ["Dự toán (BOM × giá + giờ chuẩn)", s.est_total]] as const) info(`${k.padEnd(34)} ${money(v).padStart(16)}`);
info(`Biên lãi gộp ${s.margin_pct ?? "—"}% · ${s.hours} giờ công thực tế · giá vốn thành phẩm đã nhập ${money(s.fg_made)}, đã giao ${money(s.fg_delivered)}`);
info("Dự toán ↔ thực tế theo vật tư:");
for (const m of pnl.materials) info(`  ${m.code.padEnd(11)} dự toán ${String(m.est_qty).padStart(5)} ${String(m.unit ?? "").padEnd(4)} ${money(m.est_cost).padStart(14)} · thực tế ${String(m.act_qty).padStart(5)} ${money(m.act_cost).padStart(14)}`);
Number(s.material) > 0 && Number(s.labor) > 0 && Number(s.revenue) > 0 ? ok("Có đủ doanh thu, vật tư (sổ kho ERPNext) và nhân công (Job Card)") : bad("Thiếu thành phần lãi lỗ");
console.log("  Tổng hợp các mã đơn:");
for (const r of await acc.rpc<any[]>("fin_pnl_list", {})) info(`${r.code} · doanh thu ${money(r.revenue)} · giá vốn ${money(r.total_cost)} · lãi ${money(r.profit)}${r.margin_pct == null ? "" : ` (${r.margin_pct}%)`}`);

title("8. Phân quyền — người không được xem giá không thấy tiền");
for (const email of ["thukho@alda.vn", "sanxuat@alda.vn", "qc@alda.vn", "laixe@alda.vn", "kythuat@alda.vn", "muahang@alda.vn"]) {
  const u: User = await login(email);
  const leaks: string[] = [];
  for (const [fn, args] of [["fin_aging", { p_kind: "sales" }], ["fin_aging", { p_kind: "purchase" }], ["fin_schedule", {}], ["fin_pnl_list", {}], ["fin_payment_list", {}], ["fin_invoice_list", { p_kind: "sales" }], ["fin_rate_list", {}]] as const)
    try { await u.rpc(fn, args); leaks.push(fn); } catch { /* bị chặn là đúng */ }
  for (const t of ["fin_erp_invoices", "fin_erp_payments", "fin_payment_schedule", "fin_erp_billables", "fin_hour_rates"])
    if ((await u.rest<any[]>(`${t}?select=*&limit=1`)).length) leaks.push(t);
  leaks.length ? bad(`${email}: đọc được ${leaks.join(", ")}`) : ok(`${email}: không đọc được bất kỳ số liệu tài chính nào`);
}
const sales = await login("kinhdoanh@alda.vn");
const own = await sales.rpc<any>("fin_aging", { p_kind: "sales" });
ok(`kinhdoanh@: xem phải thu khách mình phụ trách (${own.items.length} hoá đơn)`);
await rejected("kinhdoanh@ xem công nợ phải trả", () => sales.rpc("fin_aging", { p_kind: "purchase" }));
await rejected("kinhdoanh@ xem lãi lỗ", () => sales.rpc("fin_pnl_list", {}));
await rejected("kinhdoanh@ lập phiếu thu", () => sales.rpc("fin_payment_create", { p: { direction: "receive", amount: 1, method: "cash" } }));

console.log(`\n${failures ? `✗ ${failures} bước lỗi` : "✓ Tất cả bước đạt"}`);
await pool.end();
process.exit(failures ? 1 : 0);
