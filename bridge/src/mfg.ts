// Kỹ thuật + Sản xuất: repo → ERPNext (Workstation, Operation, Routing, BOM có công đoạn, Work Order, Job Card, Manufacture)
// và ERPNext → repo (trạng thái Work Order, vật tư cần, Job Card).
import { call } from "./db.js";
import { erp, ErpError, type Doc } from "./erp.js";
import type { Ctx } from "./handlers.js";

type Ensure = (ctx: Ctx, entity: string, id: string, linkEntity?: string) => Promise<string>;
type LinkOf = (entity: string, id: string | null | undefined) => Promise<string | undefined>;
type Link = (entity: string, id: string, doctype: string, name: string) => Promise<void>;
type UomFn = (code: string | null | undefined) => Promise<string>;

const payload = (entity: string, id: string) => call<Doc | null>("bridge_mfg_payload", entity, id);
const vnTime = (iso: string) =>
  new Date(iso).toLocaleString("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" }).replace("T", " ");

async function ensureOperation(name: string, workstation: string): Promise<string> {
  const op = name.trim().slice(0, 140);
  if (!(await erp.tryGet("Operation", op))) await erp.insert("Operation", { name: op, __newname: op, workstation });
  return op;
}

export function mfgHandlers(h: { ensure: Ensure; linkOf: LinkOf; link: Link; uom: UomFn }) {
  const { ensure, linkOf, link, uom } = h;

  return {
    async workstation(_ctx: Ctx, id: string) {
      const w = await payload("workstation", id);
      if (!w) return;
      const name = String(w.name).slice(0, 140);
      const prev = await linkOf("workstation", id);
      const doc = { workstation_name: name, production_capacity: Number(w.capacity) || 1, description: [w.code, w.bay && `Nhịp ${w.bay}`, w.note].filter(Boolean).join(" · "),
        disabled: w.active ? 0 : 1 };
      if (prev && prev !== name) {
        // Đổi tên trạm → đổi tên doc ERPNext (giữ lịch sử Job Card)
        await erp.method("frappe.client.rename_doc", { doctype: "Workstation", old_name: prev, new_name: name, merge: 0 });
      }
      if (await erp.tryGet("Workstation", name)) await erp.update("Workstation", name, doc);
      else await erp.insert("Workstation", doc);
      await link("workstation", id, "Workstation", name);
    },

    async routing(ctx: Ctx, id: string) {
      const r = await payload("routing", id);
      if (!r) return;
      const operations: Doc[] = [];
      for (const o of r.ops as Doc[]) {
        const ws = await ensure(ctx, "workstation", o.workstation_id);
        operations.push({ operation: await ensureOperation(o.name, ws), workstation: ws, time_in_mins: Number(o.hours) * 60, sequence_id: o.seq, description: o.name });
      }
      const name = String(r.name).slice(0, 140);
      if (await erp.tryGet("Routing", name)) await erp.update("Routing", name, { operations, disabled: r.active ? 0 : 1 });
      else await erp.insert("Routing", { routing_name: name, operations, disabled: r.active ? 0 : 1 });
      await link("routing", id, "Routing", name);
    },

    // BOM đã duyệt trên web → ERPNext BOM (submit, mặc định) kèm công đoạn theo quy trình → bản repo có hiệu lực
    async bom(ctx: Ctx, id: string) {
      const b = await payload("bom", id);
      if (!b) return;
      if (b.status !== "approved") return;               // nháp / chờ duyệt: chưa sang ERPNext
      let erpName: string | undefined = b.erp_name ?? (await erp.findBySupabaseId("BOM", id, [["docstatus", "=", 1]]))?.name;
      if (!erpName) {
        const item = await ensure(ctx, "product", b.product_id);
        const items: Doc[] = [];
        for (const i of b.items as Doc[]) items.push({ item_code: await ensure(ctx, "material", i.material_id), qty: Number(i.qty), uom: await uom(i.unit) });
        if (!items.length) throw new ErpError("BOM chưa có vật tư", 417, true);
        const operations: Doc[] = [];
        for (const o of b.ops as Doc[]) {
          const ws = await ensure(ctx, "workstation", o.workstation_id);
          operations.push({ operation: await ensureOperation(o.name, ws), workstation: ws, time_in_mins: Number(o.hours) * 60, sequence_id: o.seq, description: o.name });
        }
        // Bản nháp cũ do lần đồng bộ trước để lại (chưa submit) → xoá để tạo lại đúng nội dung đã duyệt
        for (const d of await erp.list("BOM", { filters: [["custom_supabase_id", "=", id], ["docstatus", "=", 0]] }))
          await erp.method("frappe.client.delete", { doctype: "BOM", name: d.name });
        const doc = await erp.insert("BOM", {
          item, quantity: Number(b.qty) || 1, company: ctx.company, is_active: 1, is_default: 1, rm_cost_as_per: "Valuation Rate",
          with_operations: operations.length ? 1 : 0, routing: b.routing_erp ?? undefined, operations, transfer_material_against: "Work Order",
          items, custom_supabase_id: id, docstatus: 1,
        });
        erpName = doc.name;
      }
      await call("bridge_bom_synced", id, erpName);
    },

    // Phát hành → Work Order (submit) → ERPNext sinh Job Card theo công đoạn. Dừng / tiếp tục / huỷ theo trạng thái repo.
    async work_order(ctx: Ctx, id: string) {
      const w = await payload("work_order", id);
      if (!w) return;
      let name: string | undefined = w.erp_name ?? (await erp.findBySupabaseId("Work Order", id, [["docstatus", "in", [1, 2]]]))?.name;
      if (w.status === "releasing" && !name) {
        if (!w.bom_erp) throw new ErpError("BOM của lệnh chưa có bên ERPNext", 417, true);
        // Gọi qua API, ERPNext không tự chép công đoạn từ BOM (việc này do form trên web làm) → chép tay để sinh Job Card
        const bomDoc = await erp.get("BOM", w.bom_erp);
        const operations = ((bomDoc.operations as Doc[]) ?? []).map((o) => ({
          operation: o.operation, workstation: o.workstation, sequence_id: o.sequence_id, description: o.description, bom: w.bom_erp,
          time_in_mins: Number(o.time_in_mins) * Number(w.qty) / Math.max(Number(bomDoc.quantity) || 1, 1e-9), hour_rate: o.hour_rate,
        }));
        const doc = await erp.insert("Work Order", { operations,
          production_item: await ensure(ctx, "product", w.product_id), bom_no: w.bom_erp, qty: Number(w.qty), company: ctx.company,
          project: w.project_id ? await ensure(ctx, "project", w.project_id) : undefined,
          planned_start_date: `${w.planned_start ?? new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" })} 07:30:00`,
          expected_delivery_date: w.due_date ?? undefined,
          source_warehouse: w.source_warehouse_id ? await ensure(ctx, "warehouse", w.source_warehouse_id) : undefined,
          wip_warehouse: await ensure(ctx, "warehouse", w.wip_warehouse_id),
          fg_warehouse: await ensure(ctx, "warehouse", w.fg_warehouse_id),
          skip_transfer: 0, transfer_material_against: "Work Order", use_multi_level_bom: 0,
          description: w.note ?? undefined, custom_supabase_id: id, docstatus: 1,
        });
        name = doc.name;
      }
      if (!name) return;
      let wo = await erp.get("Work Order", name);
      const setStatus = (status: string) => erp.method("erpnext.manufacturing.doctype.work_order.work_order.stop_unstop", { work_order: name, status });
      if (w.status === "cancelling" && wo.docstatus === 1) {
        for (const jc of await erp.list("Job Card", { filters: [["work_order", "=", name], ["docstatus", "=", 0]] }))
          await erp.method("frappe.client.delete", { doctype: "Job Card", name: jc.name });
        await erp.method("frappe.client.cancel", { doctype: "Work Order", name });
      } else if (w.status === "stopped" && wo.status !== "Stopped") await setStatus("Stopped");
      else if (w.status === "released" && wo.status === "Stopped") await setStatus("Resumed");
      wo = await erp.get("Work Order", name);
      await call("bridge_apply_wo", wo);
      await mirrorJobCards([name]);
    },

    // Báo công đoạn → thêm time log vào Job Card; đủ số lượng thì submit Job Card
    async job_log(_ctx: Ctx, id: string, outbox?: number) {
      const l = await payload("job_log", id);
      if (!l || l.status !== "posting") { if (outbox) await call("bridge_done", outbox); return; }
      const jc = await erp.get("Job Card", l.job_erp);
      const from = vnTime(l.from_time), to = vnTime(l.to_time);
      const logs = (jc.time_logs as Doc[] | undefined) ?? [];
      if (jc.docstatus === 0 && !logs.some((t) => String(t.from_time).startsWith(from.slice(0, 16)) && String(t.to_time).startsWith(to.slice(0, 16)))) {
        logs.push({ from_time: from, to_time: to, completed_qty: Number(l.completed_qty), time_in_mins: (Date.parse(l.to_time) - Date.parse(l.from_time)) / 60000 });
        await erp.update("Job Card", jc.name, { time_logs: logs });
      }
      const fresh = await erp.get("Job Card", jc.name);
      if (fresh.docstatus === 0 && Number(fresh.total_completed_qty) >= Number(fresh.for_quantity))
        await erp.update("Job Card", jc.name, { docstatus: 1 });
      await call("bridge_mfg_posted", "job_log", id, jc.name, outbox);
      const wo = await erp.get("Work Order", jc.work_order);
      await call("bridge_apply_wo", wo);
      await mirrorJobCards([jc.work_order]);
    },

    // Hoàn thành → Stock Entry Manufacture (trừ vật tư đã cấp ở xưởng, nhập thành phẩm)
    async wo_completion(_ctx: Ctx, id: string, outbox?: number) {
      const c = await payload("wo_completion", id);
      if (!c || c.status !== "posting") { if (outbox) await call("bridge_done", outbox); return; }
      let se = (await erp.findBySupabaseId("Stock Entry", id, [["docstatus", "=", 1]]))?.name;
      if (!se) {
        const draft = await erp.method<Doc>("erpnext.manufacturing.doctype.work_order.work_order.make_stock_entry",
          { work_order_id: c.wo_erp, purpose: "Manufacture", qty: Number(c.qty) });
        se = (await erp.insert("Stock Entry", { ...draft, custom_supabase_id: id, remarks: `Hoàn thành ${c.wo_code} (ALDA repo)`, docstatus: 1 })).name;
      }
      await call("bridge_mfg_posted", "wo_completion", id, se, outbox);
      await call("bridge_apply_wo", await erp.get("Work Order", c.wo_erp));
    },
  };
}

const JC_FIELDS = ["name", "work_order", "operation", "workstation", "sequence_id", "idx", "for_quantity", "total_completed_qty", "total_time_in_mins",
  "status", "docstatus", "actual_start_date", "actual_end_date", "modified"];

/** Chép Job Card (theo danh sách lệnh, hoặc mọi Job Card đổi kể từ lần trước). */
export async function mirrorJobCards(workOrders?: string[]): Promise<number> {
  const withPlan = async (rows: Doc[]) => {
    for (const r of rows) {
      const wo = await erp.get("Work Order", r.work_order).catch(() => null);
      const op = (wo?.operations as Doc[] | undefined)?.find((o) => o.operation === r.operation && (!r.sequence_id || o.sequence_id === r.sequence_id));
      // time_in_mins của Work Order Operation là tổng cho cả lệnh → quy theo số lượng của Job Card
      r.planned_hours = op ? Number(op.time_in_mins) / 60 * (Number(r.for_quantity) || 0) / Math.max(Number(wo?.qty) || 1, 1e-9) : 0;
    }
    return rows;
  };
  if (workOrders) {
    const rows = await erp.list("Job Card", { fields: JC_FIELDS, filters: [["work_order", "in", workOrders]], limit: 500 });
    return call<number>("bridge_apply_job_cards", await withPlan(rows));
  }
  let cursor = (await call<string | null>("bridge_get_state", "jc_modified")) ?? "1900-01-01 00:00:00";
  let n = 0;
  for (;;) {
    const rows = await erp.list("Job Card", { fields: JC_FIELDS, filters: [["modified", ">", cursor]], order_by: "modified asc", limit: 200 });
    if (!rows.length) break;
    n += await call<number>("bridge_apply_job_cards", await withPlan(rows));
    cursor = rows[rows.length - 1].modified;
    await call("bridge_set_state", "jc_modified", cursor);
    if (rows.length < 200) break;
  }
  return n;
}

/** Chép Work Order do repo tạo (trạng thái, sản lượng, vật tư đã cấp) kể từ lần trước. */
export async function mirrorWorkOrders(): Promise<number> {
  let cursor = (await call<string | null>("bridge_get_state", "wo_modified")) ?? "1900-01-01 00:00:00";
  const rows = await erp.list("Work Order", { fields: ["name", "modified"], filters: [["modified", ">", cursor], ["custom_supabase_id", "is", "set"]], order_by: "modified asc", limit: 100 });
  for (const r of rows) {
    await call("bridge_apply_wo", await erp.get("Work Order", r.name));
    cursor = r.modified;
    await call("bridge_set_state", "wo_modified", cursor);
  }
  return rows.length;
}
