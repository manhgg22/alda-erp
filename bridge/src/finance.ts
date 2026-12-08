// TÀI CHÍNH: repo → ERPNext (Sales Invoice, Purchase Invoice, Payment Entry) và ERPNext → repo (mirrorFinance:
// hoá đơn, phiếu thu/chi, phiếu nhận / phiếu giao / đơn bán chưa lập hoá đơn).
// Idempotent: mọi chứng từ tạo ra mang custom_supabase_id = id yêu cầu bên repo; tìm trước khi tạo.
import { call } from "./db.js";
import { erp, ErpError, type Doc } from "./erp.js";
import type { Ctx } from "./handlers.js";

type Ensure = (ctx: Ctx, entity: string, id: string, linkEntity?: string) => Promise<string>;
type LinkOf = (entity: string, id: string | null | undefined) => Promise<string | undefined>;
type Link = (entity: string, id: string, doctype: string, name: string) => Promise<void>;
type UomFn = (code: string | null | undefined) => Promise<string>;

const TERM_ITEM = "ALDA-DOT-THU";
const OTHER_ITEM = "ALDA-BAN-KHAC";
const MODE: Record<string, string> = { cash: "Cash", bank: "Bank Transfer" };

const payload = (entity: string, id: string) => call<Doc | null>("bridge_finance_payload", entity, id);
const business = (msg: string) => new ErpError(msg, 417, true);
const total = (d: Doc) => Number(d.rounded_total) || Number(d.grand_total) || 0;

// ---------- Đọc chứng từ ERPNext → dạng gọn để SQL ghi vào bản sao ----------
function invoiceRow(doctype: string, d: Doc): Doc {
  return {
    doctype, name: d.name, party: d.customer ?? d.supplier, project: d.project, posting_date: d.posting_date, due_date: d.due_date, bill_no: d.bill_no,
    net_total: d.net_total, grand_total: d.grand_total, rounded_total: d.rounded_total, outstanding_amount: d.outstanding_amount, docstatus: d.docstatus,
    status: d.status, is_return: d.is_return, return_against: d.return_against, custom_supabase_id: d.custom_supabase_id, modified: d.modified,
    items: ((d.items as Doc[]) ?? []).map((i) => ({ idx: i.idx, item_code: i.item_code, item_name: i.item_name, project: i.project, qty: i.qty, net_amount: i.net_amount })),
  };
}
function paymentRow(d: Doc): Doc {
  return {
    name: d.name, payment_type: d.payment_type, party_type: d.party_type, party: d.party, project: d.project, posting_date: d.posting_date,
    paid_amount: d.paid_amount, unallocated_amount: d.unallocated_amount, mode_of_payment: d.mode_of_payment, reference_no: d.reference_no,
    docstatus: d.docstatus, custom_supabase_id: d.custom_supabase_id, modified: d.modified,
    references: ((d.references as Doc[]) ?? []).map((r) => ({ reference_name: r.reference_name, allocated_amount: r.allocated_amount })),
  };
}
function billableRow(doctype: string, d: Doc): Doc {
  return {
    doctype, name: d.name, party: d.supplier && doctype === "Purchase Receipt" ? d.supplier : d.customer,
    project: d.project || ((d.items as Doc[]) ?? []).find((i) => i.project)?.project,
    posting_date: d.posting_date ?? d.transaction_date, net_total: d.net_total, grand_total: total(d), per_billed: d.per_billed, status: d.status,
    docstatus: d.docstatus, is_return: d.is_return, modified: d.modified,
  };
}

async function applyInvoices(doctype: string, names: Iterable<string>): Promise<number> {
  const rows: Doc[] = [];
  for (const n of names) rows.push(invoiceRow(doctype, await erp.get(doctype, n)));
  return rows.length ? call<number>("bridge_fin_apply_invoices", rows) : 0;
}
async function applyPayments(names: Iterable<string>): Promise<number> {
  const rows: Doc[] = [];
  for (const n of names) rows.push(paymentRow(await erp.get("Payment Entry", n)));
  return rows.length ? call<number>("bridge_fin_apply_payments", rows) : 0;
}
async function applyBillables(doctype: string, names: Iterable<string>): Promise<number> {
  const rows: Doc[] = [];
  for (const n of names) rows.push(billableRow(doctype, await erp.get(doctype, n)));
  return rows.length ? call<number>("bridge_fin_apply_billables", rows) : 0;
}

// ---------- Cấu hình ERPNext dùng khi lập chứng từ ----------
async function ensureServiceItem(ctx: Ctx, code: string, name: string): Promise<string> {
  if (!(await erp.tryGet("Item", code)))
    await erp.insert("Item", { item_code: code, item_name: name, item_group: ctx.productGroup, stock_uom: "Nos", is_stock_item: 0 });
  return code;
}
async function vatTemplate(ctx: Ctx, rate: number): Promise<string> {
  const found = (await erp.list("Item Tax Template", { filters: [["title", "=", `VAT ${rate}%`], ["company", "=", ctx.company]], limit: 1 }))[0];
  if (!found) throw business(`ERPNext chưa có mẫu thuế "VAT ${rate}%" — chạy npm run setup:erpnext`);
  return found.name;
}
function vatRow(ctx: Ctx, included: boolean): Doc {
  if (!ctx.vatAccount) throw business("ERPNext chưa có tài khoản thuế GTGT");
  return { charge_type: "On Net Total", account_head: ctx.vatAccount, description: "Thuế GTGT đầu ra", rate: 0, included_in_print_rate: included ? 1 : 0 };
}
/** Cấn tạm ứng / đặt cọc vào hoá đơn bán, tối đa bằng tổng hoá đơn. */
function advanceRows(advances: Doc[], invoiceTotal: number): Doc[] {
  let left = invoiceTotal;
  const rows: Doc[] = [];
  for (const a of advances) {
    const take = Math.min(left, Number(a.unallocated));
    if (take <= 0.5) continue;
    rows.push({ reference_type: "Payment Entry", reference_name: a.erp_name, advance_amount: Number(a.unallocated), allocated_amount: take, ref_exchange_rate: 1 });
    left -= take;
  }
  return rows;
}

export function financeHandlers(h: { ensure: Ensure; linkOf: LinkOf; link: Link; uom: UomFn }) {
  const { ensure, link, uom } = h;

  async function salesDoc(ctx: Ctx, p: Doc, head: Doc): Promise<Doc> {
    if (p.source === "delivery_note" || p.source === "sales_order") {
      const method = p.source === "delivery_note"
        ? "erpnext.stock.doctype.delivery_note.delivery_note.make_sales_invoice"
        : "erpnext.selling.doctype.sales_order.sales_order.make_sales_invoice";
      const draft = await erp.method<Doc>(method, { source_name: p.source_ref });
      if (!(draft.items as Doc[])?.length) throw business(`${p.source_ref} đã lập đủ hoá đơn`);
      if (head.project) for (const i of draft.items as Doc[]) i.project ||= head.project;
      return { ...draft, ...head, payment_terms_template: null, payment_schedule: [], allocate_advances_automatically: 0, update_stock: 0,
        advances: advanceRows(p.advances, total(draft)) };
    }
    const customer = await ensure(ctx, "partner", p.party_id, "customer");
    const items: Doc[] = [];
    if (p.source === "term") {
      const t = p.term as Doc | null;
      const name = `${t?.name ?? "Thanh toán theo hợp đồng"} — ${p.project_code ?? ""}`.slice(0, 140);
      items.push({ item_code: await ensureServiceItem(ctx, TERM_ITEM, "Thanh toán theo đợt hợp đồng"), item_name: name,
        description: [`Đợt ${t?.seq ?? ""}: ${t?.name ?? ""}${t?.percent ? ` (${Number(t.percent)}%)` : ""}`, p.project_code && `Mã đơn ${p.project_code}`, p.product_name, t?.condition]
          .filter(Boolean).join(" · "),
        qty: 1, rate: Number(p.amount), project: head.project, item_tax_template: await vatTemplate(ctx, Number(p.vat_rate)), custom_supabase_line_id: p.term_id });
    } else {
      for (const l of p.lines as Doc[]) {
        const item = l.product_id ? await ensure(ctx, "product", l.product_id) : await ensureServiceItem(ctx, OTHER_ITEM, "Hàng hoá / dịch vụ khác");
        items.push({ item_code: item, item_name: String(l.description).slice(0, 140), description: l.description, qty: Number(l.qty), rate: Number(l.rate),
          uom: l.unit ? await uom(l.unit) : undefined, conversion_factor: 1, project: head.project, item_tax_template: await vatTemplate(ctx, Number(l.vat_rate)),
          custom_supabase_line_id: l.id });
      }
    }
    return { ...head, customer, items, taxes: [vatRow(ctx, p.source === "term")], update_stock: 0, advances: advanceRows(p.advances, Number(p.amount)) };
  }

  return {
    async fin_invoice(ctx: Ctx, id: string) {
      const p = await payload("fin_invoice", id);
      if (!p || !["posting", "cancelling"].includes(p.status)) return;
      const doctype = p.kind === "sales" ? "Sales Invoice" : "Purchase Invoice";

      if (p.status === "cancelling") {
        const doc = await erp.get(doctype, p.erp_name);
        if (doc.docstatus === 1) await erp.method("frappe.client.cancel", { doctype, name: p.erp_name });
        await applyInvoices(doctype, [p.erp_name]);
        await applyPayments(((doc.advances as Doc[]) ?? []).filter((a) => a.reference_type === "Payment Entry").map((a) => a.reference_name));
        if (p.source_ref) await applyBillables(sourceDoctype(p.source), [p.source_ref]);
        await call("bridge_fin_synced", "fin_invoice", id, p.erp_name, "cancelled");
        return;
      }

      let name: string | undefined = (await erp.findBySupabaseId(doctype, id, [["docstatus", "=", 1]]))?.name;
      if (!name) {
        const project = p.project_id ? await ensure(ctx, "project", p.project_id) : undefined;
        const head: Doc = {
          company: ctx.company, posting_date: p.posting_date, set_posting_time: 1, due_date: p.due_date, project, custom_supabase_id: id,
          disable_rounded_total: 1, docstatus: 1,
          remarks: [`${p.code} (ALDA repo)`, p.project_code && `Mã đơn ${p.project_code}`, p.bill_no && `Số hoá đơn ${p.bill_no}`, p.note].filter(Boolean).join(" — "),
        };
        let doc: Doc;
        if (p.kind === "purchase") {
          const draft = await erp.method<Doc>("erpnext.stock.doctype.purchase_receipt.purchase_receipt.make_purchase_invoice", { source_name: p.source_ref });
          if (!(draft.items as Doc[])?.length) throw business(`${p.source_ref} đã lập đủ hoá đơn`);
          doc = { ...draft, ...head, project: head.project ?? draft.project, bill_no: p.bill_no, bill_date: p.bill_date, payment_terms_template: null, payment_schedule: [], update_stock: 0 };
        } else doc = await salesDoc(ctx, p, head);
        name = (await erp.insert(doctype, doc)).name as string;
      }
      await link("fin_invoice", id, doctype, name);
      const saved = await erp.get(doctype, name);
      await applyInvoices(doctype, [name]);
      await applyPayments(((saved.advances as Doc[]) ?? []).filter((a) => a.reference_type === "Payment Entry").map((a) => a.reference_name));
      if (p.source_ref) await applyBillables(sourceDoctype(p.source), [p.source_ref]);
      await call("bridge_fin_synced", "fin_invoice", id, name, "submitted");
    },

    async fin_payment(ctx: Ctx, id: string) {
      const p = await payload("fin_payment", id);
      if (!p || !["posting", "cancelling"].includes(p.status)) return;
      const receive = p.direction === "receive";
      const invoiceType = receive ? "Sales Invoice" : "Purchase Invoice";
      const refs = (p.allocations as Doc[]).map((a) => String(a.erp_invoice));

      if (p.status === "cancelling") {
        const pe = await erp.get("Payment Entry", p.erp_name);
        const used = ((pe.references as Doc[]) ?? []).filter((r) => r.reference_doctype === invoiceType).map((r) => String(r.reference_name));
        if (pe.docstatus === 1) await erp.method("frappe.client.cancel", { doctype: "Payment Entry", name: p.erp_name });
        await applyPayments([p.erp_name]);
        await applyInvoices(invoiceType, new Set([...refs, ...used]));
        await call("bridge_fin_synced", "fin_payment", id, p.erp_name, "cancelled");
        return;
      }

      let name: string | undefined = (await erp.findBySupabaseId("Payment Entry", id, [["docstatus", "=", 1]]))?.name;
      if (!name) {
        const party = await ensure(ctx, "partner", p.party_id, receive ? "customer" : "supplier");
        const company = await erp.get("Company", ctx.company);
        const mode = MODE[p.method];
        const mop = await erp.tryGet("Mode of Payment", mode);
        const money = ((mop?.accounts as Doc[]) ?? []).find((a) => a.company === ctx.company)?.default_account;
        if (!money) throw business(`ERPNext chưa gắn tài khoản cho hình thức "${mode}" — chạy npm run setup:erpnext`);
        const partyAccount = receive ? company.default_receivable_account : company.default_payable_account;
        name = (await erp.insert("Payment Entry", {
          payment_type: receive ? "Receive" : "Pay", company: ctx.company, posting_date: p.paid_date, mode_of_payment: mode,
          party_type: receive ? "Customer" : "Supplier", party,
          paid_from: receive ? partyAccount : money, paid_to: receive ? money : partyAccount,
          paid_amount: Number(p.amount), received_amount: Number(p.amount), source_exchange_rate: 1, target_exchange_rate: 1,
          reference_no: p.reference_no || p.code, reference_date: p.paid_date,
          project: p.project_id ? await ensure(ctx, "project", p.project_id) : undefined,
          references: (p.allocations as Doc[]).map((a) => ({ reference_doctype: invoiceType, reference_name: a.erp_invoice, allocated_amount: Number(a.amount) })),
          custom_remarks: 1,
          remarks: [`${p.code} (ALDA repo)`, p.project_code && `Mã đơn ${p.project_code}`, p.term_name, p.note].filter(Boolean).join(" — "),
          custom_supabase_id: id, docstatus: 1,
        })).name as string;
      }
      await link("fin_payment", id, "Payment Entry", name);
      await applyPayments([name]);
      await applyInvoices(invoiceType, refs);
      await call("bridge_fin_synced", "fin_payment", id, name, "posted");
    },
  };
}

const sourceDoctype = (source: string) =>
  source === "purchase_receipt" ? "Purchase Receipt" : source === "delivery_note" ? "Delivery Note" : "Sales Order";

// ---------- ERPNext → repo ----------
/**
 * Gom tên chứng từ cần đọc lại: đổi kể từ lần trước + đang mở bên ERPNext + đang mở bên repo.
 * Chỉ trả về chứng từ có "chữ ký" (modified | số còn lại) khác bản sao.
 */
async function changed(doctype: string, valueField: string, openFilter: unknown[], base: unknown[], open: Record<string, string>, cursorKey: string) {
  const fields = ["name", "modified", valueField];
  const seen = new Map<string, Doc>();
  const cursor = (await call<string | null>("bridge_get_state", cursorKey)) ?? "1900-01-01 00:00:00";
  const recent = await erp.list(doctype, { fields, filters: [...base, ["docstatus", "in", [1, 2]], ["modified", ">", cursor]], order_by: "modified asc", limit: 500 });
  for (const r of recent) seen.set(r.name, r);
  for (const r of await erp.list(doctype, { fields, filters: [...base, ["docstatus", "=", 1], openFilter] })) seen.set(r.name, r);
  const rest = Object.keys(open).filter((n) => !seen.has(n));
  for (let i = 0; i < rest.length; i += 100)
    for (const r of await erp.list(doctype, { fields, filters: [["name", "in", rest.slice(i, i + 100)]] })) seen.set(r.name, r);
  const names = [...seen.values()].filter((r) => open[r.name] !== `${r.modified}|${Math.round(Number(r[valueField]))}`).map((r) => String(r.name));
  const done = async () => { if (recent.length) await call("bridge_set_state", cursorKey, recent[recent.length - 1].modified); };
  return { names, done };
}

/**
 * Chép số liệu tài chính từ ERPNext (kể cả chứng từ kế toán lập thẳng trong ERPNext) và nhắc đợt thu đến hạn.
 * Người điều phối gắn vào vòng lặp worker (sau mirrorStockLedger).
 */
export async function mirrorFinance(): Promise<{ invoices: number; payments: number; billables: number; reminders: number }> {
  const open = await call<Record<string, Record<string, string>>>("bridge_fin_open");
  const out = { invoices: 0, payments: 0, billables: 0, reminders: 0 };

  for (const [key, doctype] of [["sales", "Sales Invoice"], ["purchase", "Purchase Invoice"]] as const) {
    const c = await changed(doctype, "outstanding_amount", ["outstanding_amount", "!=", 0], [], open[key], `fin_${key}_modified`);
    out.invoices += await applyInvoices(doctype, c.names);
    await c.done();
  }
  const pay = await changed("Payment Entry", "unallocated_amount", ["unallocated_amount", ">", 0], [["party_type", "in", ["Customer", "Supplier"]]], open.payment, "fin_payment_modified");
  out.payments = await applyPayments(pay.names);
  await pay.done();
  for (const doctype of ["Purchase Receipt", "Delivery Note", "Sales Order"]) {
    const c = await changed(doctype, "per_billed", ["per_billed", "<", 100], [], open[doctype], `fin_${doctype.replace(/ /g, "_").toLowerCase()}_modified`);
    out.billables += await applyBillables(doctype, c.names);
    await c.done();
  }
  out.reminders = await call<number>("bridge_fin_check_due");
  return out;
}
