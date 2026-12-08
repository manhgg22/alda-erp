// Mỗi thực thể repo → chứng từ ERPNext tương ứng.
// Quy ước: mọi bản ghi ERPNext do bridge tạo đều có custom_supabase_id = id bên repo,
// nên chạy lại bao nhiêu lần cũng không sinh trùng (idempotent).
import { call } from "./db.js";
import { erp, ErpError, type Doc } from "./erp.js";
import { config } from "./config.js";
import { mfgHandlers } from "./mfg.js";
import { qcHandlers } from "./qc.js";
import { financeHandlers } from "./finance.js";
import { drawingHandlers } from "./drawing.js";

export type Ctx = {
  company: string; abbr: string;
  materialGroup: string; productGroup: string; whParent: string;
  customerGroup: string; supplierGroup: string; territory: string;
  vatAccount?: string; miscItem: string;
};

export const MATERIAL_GROUP = "Vật tư ALDA";
export const PRODUCT_GROUP = "Thành phẩm ALDA";
export const WH_PARENT = "Kho ALDA";

export async function loadCtx(): Promise<Ctx> {
  const company = config.erp.company || (await erp.list("Company", { limit: 1 }))[0]?.name;
  if (!company) throw new Error("ERPNext chưa có Company — chạy `npm run setup:erpnext` trước");
  const c = await erp.get("Company", company);
  const firstLeaf = async (doctype: string, prefer: string[]) => {
    for (const p of prefer) if (await erp.tryGet(doctype, p)) return p;
    return (await erp.list(doctype, { filters: [["is_group", "=", 0]], limit: 1 }))[0]?.name ?? prefer.at(-1)!;
  };
  return {
    company, abbr: c.abbr,
    materialGroup: MATERIAL_GROUP, productGroup: PRODUCT_GROUP, whParent: `${WH_PARENT} - ${c.abbr}`,
    customerGroup: await firstLeaf("Customer Group", ["Commercial", "All Customer Groups"]),
    supplierGroup: await firstLeaf("Supplier Group", ["Raw Material", "All Supplier Groups"]),
    territory: (await erp.tryGet("Territory", "Vietnam")) ? "Vietnam" : "All Territories",
    // Tài khoản thuế GTGT đầu vào dùng cho VAT từng dòng PO (Setup Wizard Việt Nam tạo "VAT - <abbr>")
    vatAccount: (await erp.list("Account", { filters: [["company", "=", company], ["account_type", "=", "Tax"], ["is_group", "=", 0]], fields: ["name"], order_by: "name asc" }))
      .map((a) => a.name).sort((a, b) => Number(!a.startsWith("VAT")) - Number(!b.startsWith("VAT")))[0],
    miscItem: "ALDA-KHAC",
  };
}

/** Tạo mới hoặc cập nhật theo custom_supabase_id; trả về name ERPNext. */
async function upsert(doctype: string, id: string, doc: Doc, updateFields?: Doc): Promise<string> {
  const found = await erp.findBySupabaseId(doctype, id);
  if (found) {
    try { await erp.update(doctype, found.name, updateFields ?? doc); }
    catch (e) {
      // Trường không cho đổi sau khi đã có giao dịch (UOM, quản lý lô…) → chỉ cập nhật tên/mô tả
      if (!(e instanceof ErpError) || !e.business || !updateFields) throw e;
      const safe = Object.fromEntries(Object.entries(updateFields).filter(([k]) => ["item_name", "description", "disabled", "item_group"].includes(k)));
      await erp.update(doctype, found.name, safe);
    }
    return found.name;
  }
  const created = await erp.insert(doctype, { ...doc, custom_supabase_id: id });
  return created.name;
}

const links = new Map<string, Record<string, string>>();
export async function linkOf(entity: string, id: string | null | undefined): Promise<string | undefined> {
  if (!id) return undefined;
  let m = links.get(entity);
  if (!m || !m[id]) { m = await call<Record<string, string>>("bridge_links", entity); links.set(entity, m); }
  return m[id];
}
async function link(entity: string, id: string, doctype: string, name: string) {
  await call("bridge_link", entity, id, doctype, name);
  const m = links.get(entity) ?? {}; m[id] = name; links.set(entity, m);
}

/** Đảm bảo thực thể phụ thuộc đã có bên ERPNext (vd phiếu kho dùng vật tư mới tạo). */
async function ensure(ctx: Ctx, entity: string, id: string, linkEntity = entity): Promise<string> {
  const have = await linkOf(linkEntity, id);
  if (have) return have;
  await HANDLERS[entity](ctx, id);
  const got = await linkOf(linkEntity, id);
  if (!got) throw new Error(`Chưa đồng bộ được ${entity} ${id}`);
  return got;
}

async function ensureUom(code: string | null | undefined): Promise<string> {
  if (!code) return "Nos";
  const ex = await erp.tryGet("UOM", code);
  if (ex) return ex.name;
  return (await erp.insert("UOM", { uom_name: code, must_be_whole_number: 0 })).name;
}

/** Thuế GTGT theo dòng: ERPNext tính thuế từng dòng từ Item Tax Template (giá trị item_tax_rate gửi thẳng sẽ bị tính lại). */
async function vatTemplate(ctx: Ctx, rate: number): Promise<string> {
  const title = `VAT ${rate}%`;
  const found = (await erp.list("Item Tax Template", { filters: [["title", "=", title], ["company", "=", ctx.company]], limit: 1 }))[0];
  if (found) return found.name;
  // Tạo mẫu thuế cần quyền kế toán trưởng → làm ở bước setup (erp_setup.py), bridge chỉ dùng
  throw new ErpError(`ERPNext chưa có mẫu thuế "${title}" — kế toán tạo Item Tax Template "${title}" rồi bấm thử lại`, 417, true);
}

/** Dòng PO không gắn vật tư (dịch vụ, chi phí khác) → Item không quản kho dùng chung. */
async function ensureMiscItem(ctx: Ctx): Promise<string> {
  if (!(await erp.tryGet("Item", ctx.miscItem)))
    await erp.insert("Item", { item_code: ctx.miscItem, item_name: "Vật tư / dịch vụ khác (dòng PO không mã)", item_group: ctx.materialGroup, stock_uom: "Nos", is_stock_item: 0 });
  return ctx.miscItem;
}

/** Heat No./Lô ↔ Batch. Tên Batch trong ERPNext là duy nhất toàn hệ thống nên khi trùng giữa 2 vật tư thì thêm hậu tố mã vật tư. */
async function batchFor(item: string, heat: string, create: boolean): Promise<string> {
  const rows = await erp.list("Batch", { filters: [["item", "=", item], ["name", "in", [heat, `${heat}-${item}`]]], fields: ["name"] });
  if (rows[0]) return rows[0].name;
  if (!create) throw new ErpError(`Không có Heat/Lô "${heat}" của vật tư ${item} trong ERPNext`, 417, true);
  const taken = await erp.tryGet("Batch", heat);
  const name = taken ? `${heat}-${item}` : heat;
  await erp.insert("Batch", { batch_id: name, item, custom_heat_no: heat });
  return name;
}

type Handler = (ctx: Ctx, id: string, outbox?: number) => Promise<void>;

/** Số bộ thành phẩm mà lần cấp này hoàn tất (ERPNext tính "vật tư đã cấp" của Work Order theo fg_completed_qty). */
async function setsTransferred(woName: string, lines: Doc[]): Promise<number> {
  const wo = await erp.get("Work Order", woName);
  const req = (wo.required_items as Doc[]) ?? [];
  if (!req.length) return 0;
  let sets = Infinity;
  for (const r of req) {
    const now = lines.filter((l) => l.item_code === r.item_code).reduce((s, l) => s + Number(l.qty), 0);
    const perUnit = Number(r.required_qty) / Math.max(Number(wo.qty), 1e-9);
    sets = Math.min(sets, (Number(r.transferred_qty || 0) + now) / Math.max(perUnit, 1e-9));
  }
  const total = Math.min(Number(wo.qty), Math.floor(sets * 1000 + 1e-6) / 1000);
  return Math.max(0, +(total - Number(wo.material_transferred_for_manufacturing || 0)).toFixed(3));
}

export const HANDLERS: Record<string, Handler> = {
  async unit(_ctx, id) {
    const u = await call<Doc>("bridge_payload", "unit", id);
    if (!u) return;
    await link("unit", id, "UOM", await ensureUom(u.code));
  },

  async category(ctx, id) {
    const c = await call<Doc>("bridge_payload", "category", id);
    if (!c) return;
    const parent = c.parent_id ? await ensure(ctx, "category", c.parent_id) : ctx.materialGroup;
    const name = await upsert("Item Group", id, { item_group_name: c.name, parent_item_group: parent, is_group: 1 });
    await link("category", id, "Item Group", name);
  },

  async warehouse(ctx, id) {
    const w = await call<Doc>("bridge_payload", "warehouse", id);
    if (!w) return;
    const name = await upsert("Warehouse", id,
      { warehouse_name: `${w.code} ${w.name}`.slice(0, 120), company: ctx.company, parent_warehouse: ctx.whParent, disabled: w.active ? 0 : 1, address_line_1: w.address ?? undefined },
      { disabled: w.active ? 0 : 1 });
    await link("warehouse", id, "Warehouse", name);
  },

  async partner(ctx, id) {
    const p = await call<Doc>("bridge_payload", "partner", id);
    if (!p) return;
    if (p.kind === "supplier" || p.kind === "both") {
      const name = await upsert("Supplier", id, { supplier_name: p.name, supplier_group: ctx.supplierGroup, tax_id: p.tax_code ?? undefined, disabled: p.active ? 0 : 1 },
        { supplier_name: p.name, tax_id: p.tax_code ?? undefined, disabled: p.active ? 0 : 1 });
      await link("supplier", id, "Supplier", name);
    }
    if (p.kind === "customer" || p.kind === "both") {
      const name = await upsert("Customer", id, { customer_name: p.name, customer_group: ctx.customerGroup, territory: ctx.territory, tax_id: p.tax_code ?? undefined, disabled: p.active ? 0 : 1 },
        { customer_name: p.name, tax_id: p.tax_code ?? undefined, disabled: p.active ? 0 : 1 });
      await link("customer", id, "Customer", name);
    }
  },

  async material(ctx, id) {
    const m = await call<Doc>("bridge_payload", "material", id);
    if (!m) return;
    const group = m.category_id ? await ensure(ctx, "category", m.category_id) : ctx.materialGroup;
    const base = { item_name: String(m.name).slice(0, 140), description: [m.name, m.spec].filter(Boolean).join("\n"), item_group: group, disabled: m.active ? 0 : 1 };
    const full = { ...base, stock_uom: await ensureUom(m.unit), has_batch_no: m.track_lot ? 1 : 0 };
    const name = await upsert("Item", id, { item_code: m.code, ...full, is_stock_item: 1, include_item_in_manufacturing: 1, create_new_batch: 0 }, full);
    await link("material", id, "Item", name);
  },

  async product(ctx, id) {
    const p = await call<Doc>("bridge_payload", "product", id);
    if (!p) return;
    const base = { item_name: String(p.name).slice(0, 140), description: [p.name, p.spec].filter(Boolean).join("\n"), item_group: ctx.productGroup, disabled: p.active ? 0 : 1 };
    const name = await upsert("Item", id, { item_code: p.code, ...base, stock_uom: await ensureUom(p.unit), is_stock_item: 1, include_item_in_manufacturing: 1 }, base);
    await link("product", id, "Item", name);
  },

  async project(ctx, id) {
    const p = await call<Doc>("bridge_payload", "project", id);
    if (!p) return;
    const status = p.status === "done" ? "Completed" : p.status === "cancelled" ? "Cancelled" : "Open";
    const customer = p.customer_id ? await linkOf("customer", p.customer_id) ?? (await ensure(ctx, "partner", p.customer_id, "customer").catch(() => undefined)) : undefined;
    const doc = { project_name: `${p.code ?? ""} ${p.name}`.trim().slice(0, 140), status, expected_end_date: p.due_date ?? undefined, customer, company: ctx.company };
    const name = await upsert("Project", id, doc, doc);
    await link("project", id, "Project", name);
  },


  // PO đã gửi NCC → Purchase Order ERPNext (submit). Huỷ / đóng ở repo → huỷ / đóng bên ERPNext.
  async purchase_order(ctx, id) {
    const p = await call<Doc>("bridge_payload", "purchase_order", id);
    if (!p) return;
    const linked = await linkOf("purchase_order", id) ?? (await erp.findBySupabaseId("Purchase Order", id, [["docstatus", "=", 1]]))?.name;
    if (p.status === "cancelled" || p.status === "closed") {
      if (!linked) return;
      const po = await erp.get("Purchase Order", linked);
      if (p.status === "cancelled" && po.docstatus === 1) await erp.method("frappe.client.cancel", { doctype: "Purchase Order", name: linked });
      if (p.status === "closed" && po.docstatus === 1 && po.status !== "Closed")
        await erp.method("erpnext.buying.doctype.purchase_order.purchase_order.update_status", { status: "Closed", name: linked });
      return;
    }
    if (!["sent", "partial", "received"].includes(p.status)) return;
    let po: Doc;
    if (linked) po = await erp.get("Purchase Order", linked);
    else {
      const supplier = await ensure(ctx, "partner", p.supplier_id, "supplier");
      const wh = p.warehouse_id ? await ensure(ctx, "warehouse", p.warehouse_id) : undefined;
      const schedule = p.expected_date && p.expected_date >= p.order_date ? p.expected_date : p.order_date;
      const items: Doc[] = [];
      let taxed = false;
      for (const l of p.lines) {
        const item = l.material_id ? await ensure(ctx, "material", l.material_id) : await ensureMiscItem(ctx);
        const row: Doc = { item_code: item, description: l.description || undefined, qty: Number(l.qty), rate: Number(l.unit_price), uom: await ensureUom(l.unit),
          schedule_date: schedule, custom_supabase_line_id: l.id, project: l.project_id ? await ensure(ctx, "project", l.project_id) : undefined };
        if (l.material_id) row.warehouse = wh;
        if (Number(l.tax_rate) > 0 && ctx.vatAccount) { row.item_tax_template = await vatTemplate(ctx, Number(l.tax_rate)); taxed = true; }
        items.push(row);
      }
      if (items.some((i) => i.warehouse === undefined && i.item_code !== ctx.miscItem))
        throw new ErpError(`PO ${p.code} chưa chọn kho nhận — không tạo được Purchase Order`, 417, true);
      po = await erp.insert("Purchase Order", {
        supplier, company: ctx.company, transaction_date: p.order_date, schedule_date: schedule, custom_supabase_id: id, set_warehouse: wh,
        items, docstatus: 1,
        taxes: taxed ? [{ charge_type: "On Net Total", account_head: ctx.vatAccount, description: "Thuế GTGT đầu vào", rate: 0, category: "Total", add_deduct_tax: "Add" }] : [],
        terms: [p.payment_terms && `Thanh toán: ${p.payment_terms}`, p.delivery_address && `Giao hàng: ${p.delivery_address}`, p.note].filter(Boolean).join("\n") || undefined,
      });
    }
    await call("bridge_po_synced", id, po.name,
      (po.items as Doc[]).filter((r) => r.custom_supabase_line_id).map((r) => ({ line_id: r.custom_supabase_line_id, name: r.name })));
    const m = links.get("purchase_order") ?? {}; m[id] = po.name; links.set("purchase_order", m);
  },

  async stock_doc(ctx, id, outbox) {
    const d = await call<Doc>("bridge_payload", "stock_doc", id);
    if (!d || d.status !== "posting") { if (outbox) await call("bridge_done", outbox); return; }
    const project = d.project_id ? await ensure(ctx, "project", d.project_id) : undefined;
    const from = d.from_warehouse_id ? await ensure(ctx, "warehouse", d.from_warehouse_id) : undefined;
    const to = d.to_warehouse_id ? await ensure(ctx, "warehouse", d.to_warehouse_id) : undefined;
    const supplier = d.doc_type === "receipt" && d.partner && d.partner.kind !== "customer" ? await ensure(ctx, "partner", d.partner.id, "supplier") : undefined;
    const doctype = supplier ? "Purchase Receipt" : "Stock Entry";

    // Đã tạo ở lượt trước (bridge tắt giữa chừng)? → dùng lại, không tạo trùng
    let doc: Doc | null = null;
    const prev = await erp.findBySupabaseId(doctype, id, [["docstatus", "=", 1]]);
    if (prev) doc = await erp.get(doctype, prev.name);

    // Cấp vật tư cho lệnh sản xuất → Material Transfer for Manufacture (gắn Work Order, giữ Heat)
    const woErp = doctype === "Stock Entry" && d.doc_type === "transfer" ? await call<string | null>("bridge_stock_doc_wo", id) : null;
    // Nhập theo PO: giá, thuế lấy từ PO ERPNext (thủ kho không cần thấy giá)
    let poDoc: Doc | null = null;
    if (d.po_id && doctype === "Purchase Receipt") {
      const poName = d.po_erp ?? await ensure(ctx, "purchase_order", d.po_id);
      poDoc = await erp.get("Purchase Order", poName);
    }
    if (!doc) {
      const lines = [];
      for (const l of d.lines) {
        const item = await ensure(ctx, "material", l.material_id);
        const heat = l.heat_no || l.lot_no;
        const batch = l.track_lot && heat ? await batchFor(item, heat, d.doc_type === "receipt") : undefined;
        const rate = l.unit_cost == null ? undefined : Number(l.unit_cost);
        const row: Doc = { item_code: item, qty: Number(l.qty), custom_supabase_line_id: l.id, project };
        if (batch) Object.assign(row, { use_serial_batch_fields: 1, batch_no: batch });
        const poItem = poDoc && l.po_line_id ? (poDoc.items as Doc[]).find((i) => i.custom_supabase_line_id === l.po_line_id) : undefined;
        if (poItem) Object.assign(row, { warehouse: to, purchase_order: poDoc!.name, purchase_order_item: poItem.name, rate: poItem.rate,
          item_tax_template: poItem.item_tax_template || undefined, uom: poItem.uom, conversion_factor: poItem.conversion_factor, project: poItem.project || project });
        else if (doctype === "Purchase Receipt") Object.assign(row, { warehouse: to, rate: rate ?? 0, allow_zero_valuation_rate: rate ? 0 : 1 });
        else {
          if (d.doc_type !== "receipt") row.s_warehouse = from;
          if (d.doc_type !== "issue") row.t_warehouse = to;
          if (d.doc_type === "receipt") Object.assign(row, { basic_rate: rate ?? 0, allow_zero_valuation_rate: rate ? 0 : 1 });
        }
        lines.push(row);
      }
      const head = {
        company: ctx.company, posting_date: d.doc_date, set_posting_time: 1, custom_supabase_id: id, project,
        remarks: [`Phiếu ${d.doc_no} (ALDA repo)`, d.reason, d.note].filter(Boolean).join(" — "),
        docstatus: 1,
      };
      doc = doctype === "Purchase Receipt"
        ? await erp.insert("Purchase Receipt", { ...head, supplier, items: lines,
            taxes: (poDoc?.taxes as Doc[] | undefined)?.map((t) => ({ charge_type: t.charge_type, account_head: t.account_head, description: t.description,
              rate: t.rate, category: t.category, add_deduct_tax: t.add_deduct_tax })) ?? [] })
        : await erp.insert("Stock Entry", {
            ...head, items: lines,
            stock_entry_type: woErp ? "Material Transfer for Manufacture" : d.doc_type === "receipt" ? "Material Receipt" : d.doc_type === "issue" ? "Material Issue" : "Material Transfer",
            ...(woErp ? { work_order: woErp, fg_completed_qty: await setsTransferred(woErp, lines) } : {}),
          });
    }
    const childType = doctype === "Purchase Receipt" ? "Purchase Receipt Item" : "Stock Entry Detail";
    const posted: Doc = doc!;
    await call("bridge_stock_posted", outbox, "stock_doc", id, doctype, posted.name,
      (posted.items as Doc[]).filter((r) => r.custom_supabase_line_id).map((r) => ({ line_id: r.custom_supabase_line_id, doctype: childType, name: r.name })));
  },

  // Kiểm kê → chênh lệch dương = Stock Entry "Material Receipt", âm = "Material Issue" (tài khoản Điều chỉnh kho).
  // Dùng Stock Entry thay vì Stock Reconciliation để Stock Ledger Entry luôn có actual_qty rõ ràng khi chép về.
  async stocktake(ctx, id, outbox) {
    const s = await call<Doc>("bridge_payload", "stocktake", id);
    if (!s || s.status !== "posting") { if (outbox) await call("bridge_done", outbox); return; }
    const wh = await ensure(ctx, "warehouse", s.warehouse_id);
    const byMat = new Map<string, { delta: number; line: string; code: string; lot: boolean }>();
    for (const l of s.lines) {
      const cur = byMat.get(l.material_id) ?? { delta: 0, line: l.id, code: l.material_code, lot: l.track_lot };
      cur.delta += Number(l.counted_qty) - Number(l.system_qty);
      byMat.set(l.material_id, cur);
    }
    const plus: Doc[] = [], minus: Doc[] = [];
    for (const [mid, v] of byMat) {
      if (Math.abs(v.delta) < 1e-9) continue;
      if (v.lot) throw new ErpError(`Vật tư ${v.code} quản lý theo Heat/Lô: kiểm kê lệch phải điều chỉnh bằng phiếu nhập/xuất có ghi Heat No.`, 417, true);
      const item = await ensure(ctx, "material", mid);
      const bin = (await erp.list("Bin", { filters: [["item_code", "=", item], ["warehouse", "=", wh]], fields: ["actual_qty", "valuation_rate"], limit: 1 }))[0];
      if (v.delta < 0 && Number(bin?.actual_qty ?? 0) + v.delta < 0)
        throw new ErpError(`Tồn ERPNext của ${v.code} đã thay đổi (còn ${bin?.actual_qty ?? 0}); đếm lại trước khi chốt`, 417, true);
      const rate = Number(bin?.valuation_rate ?? 0);
      if (v.delta > 0) plus.push({ item_code: item, qty: v.delta, t_warehouse: wh, basic_rate: rate, allow_zero_valuation_rate: rate ? 0 : 1, custom_supabase_line_id: v.line });
      else minus.push({ item_code: item, qty: -v.delta, s_warehouse: wh, custom_supabase_line_id: v.line });
    }
    const existing = await erp.list("Stock Entry", { filters: [["custom_supabase_id", "=", id], ["docstatus", "=", 1]], fields: ["name", "stock_entry_type"] });
    const docs: Doc[] = [];
    for (const [type, items] of [["Material Receipt", plus], ["Material Issue", minus]] as const) {
      if (!items.length) continue;
      const prev = existing.find((e) => e.stock_entry_type === type);
      docs.push(prev ? await erp.get("Stock Entry", prev.name) : await erp.insert("Stock Entry", {
        company: ctx.company, stock_entry_type: type, posting_date: s.doc_date, set_posting_time: 1, custom_supabase_id: id,
        remarks: `Kiểm kê ${s.doc_no} (ALDA repo)${s.reason ? " — " + s.reason : ""}`, items, docstatus: 1,
      }));
    }
    await call("bridge_stock_posted", outbox, "stocktake", id, "Stock Entry", docs.length ? docs.map((d) => d.name).join(", ") : `KHONG-LECH:${s.doc_no}`,
      docs.flatMap((d) => (d.items as Doc[]).filter((r) => r.custom_supabase_line_id).map((r) => ({ line_id: r.custom_supabase_line_id, doctype: "Stock Entry Detail", name: r.name }))));
  },
};

// Kỹ thuật + Sản xuất (src/mfg.ts)
Object.assign(HANDLERS, mfgHandlers({ ensure, linkOf, link, uom: ensureUom }));

// QC: Quality Inspection (src/qc.ts)
Object.assign(HANDLERS, qcHandlers({ ensure, linkOf, link, uom: ensureUom }));

// Tài chính: hoá đơn bán/mua, thu chi (src/finance.ts)
Object.assign(HANDLERS, financeHandlers({ ensure, linkOf, link, uom: ensureUom }));

// Bản vẽ: sinh DXF bằng OmniCAD (src/drawing.ts)
Object.assign(HANDLERS, drawingHandlers());
