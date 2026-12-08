// ERPNext → repo: chép Stock Ledger Entry (sổ kho gốc) và BOM đã duyệt về Supabase.
import { call } from "./db.js";
import { erp, type Doc } from "./erp.js";

const SLE_FIELDS = ["name", "item_code", "warehouse", "posting_date", "posting_time", "posting_datetime", "actual_qty", "valuation_rate",
  "stock_value_difference", "voucher_type", "voucher_no", "voucher_detail_no", "project", "batch_no", "serial_and_batch_bundle", "modified"];

const purposeCache = new Map<string, string>();
const batchCache = new Map<string, string>();

async function heatOf(row: Doc): Promise<string | undefined> {
  let batch: string | undefined = row.batch_no || undefined;
  if (!batch && row.serial_and_batch_bundle) {
    const b = await erp.tryGet("Serial and Batch Bundle", row.serial_and_batch_bundle);
    batch = b?.entries?.[0]?.batch_no || undefined;
  }
  if (!batch) return undefined;
  if (!batchCache.has(batch)) {
    const b = await erp.tryGet("Batch", batch);
    batchCache.set(batch, b?.custom_heat_no || batch);
  }
  return batchCache.get(batch);
}

/** Một SLE có thể gồm nhiều Heat (bundle xuất FIFO) → tách thành từng dòng theo Heat để sổ Heat đúng số lượng. */
async function splitByHeat(r: Doc): Promise<Doc[]> {
  if (r.batch_no) return [{ ...r, heat_no: await heatOf(r) }];
  if (!r.serial_and_batch_bundle) return [r];
  const b = await erp.tryGet("Serial and Batch Bundle", r.serial_and_batch_bundle);
  const entries = ((b?.entries as Doc[]) ?? []).filter((e) => e.batch_no);
  if (entries.length <= 1) return [{ ...r, heat_no: await heatOf(r) }];
  const total = entries.reduce((s, e) => s + Math.abs(Number(e.qty)), 0) || 1;
  const sign = Number(r.actual_qty) < 0 ? -1 : 1;
  const parts: Doc[] = [];
  for (const [i, e] of entries.entries()) {
    const share = Math.abs(Number(e.qty)) / total;
    parts.push({ ...r, name: i === 0 ? r.name : `${r.name}#${i}`, batch_no: e.batch_no, heat_no: await heatOf({ batch_no: e.batch_no }),
      actual_qty: sign * Math.abs(Number(e.qty)), stock_value_difference: Number(r.stock_value_difference) * share });
  }
  return parts;
}

/** Chép SLE mới/đổi kể từ con trỏ `modified` lần trước. Trả về số dòng đã xử lý. */
export async function mirrorStockLedger(): Promise<{ inserted: number; updated: number; skipped: number }> {
  const total = { inserted: 0, updated: 0, skipped: 0 };
  let cursor = (await call<string | null>("bridge_get_state", "sle_modified")) ?? "1900-01-01 00:00:00";
  for (;;) {
    const rows = await erp.list("Stock Ledger Entry", {
      fields: SLE_FIELDS, filters: [["modified", ">", cursor]], order_by: "modified asc, name asc", limit: 200,
    });
    if (!rows.length) break;
    const out: Doc[] = [];
    for (const r of rows) {
      r.posting_datetime ||= `${r.posting_date} ${r.posting_time}`;
      if (r.voucher_type === "Stock Entry") {
        if (!purposeCache.has(r.voucher_no)) {
          const se = await erp.tryGet("Stock Entry", r.voucher_no);
          purposeCache.set(r.voucher_no, JSON.stringify({ purpose: se?.purpose ?? "", work_order: se?.work_order ?? "" }));
        }
        Object.assign(r, JSON.parse(purposeCache.get(r.voucher_no)!));
      }
      out.push(...await splitByHeat(r));
    }
    const res = await call<{ inserted: number; updated: number; skipped: number }>("bridge_apply_sle", out);
    total.inserted += res.inserted; total.updated += res.updated; total.skipped += res.skipped;
    cursor = rows[rows.length - 1].modified;
    await call("bridge_set_state", "sle_modified", cursor);
    if (rows.length < 200) break;
  }
  return total;
}

/** Chép BOM đã Submit/Cancel kể từ lần trước (bảng exploded_items = vật tư lá của BOM nhiều tầng). */
export async function mirrorBoms(): Promise<number> {
  let cursor = (await call<string | null>("bridge_get_state", "bom_modified")) ?? "1900-01-01 00:00:00";
  const rows = await erp.list("BOM", { fields: ["name", "modified"], filters: [["modified", ">", cursor], ["docstatus", "in", [1, 2]]], order_by: "modified asc", limit: 100 });
  for (const r of rows) {
    const bom = await erp.get("BOM", r.name);
    const res = await call<Doc>("bridge_apply_bom", bom);
    if (res?.missing_items?.length) console.warn(`[bom] ${r.name}: vật tư chưa có bên repo, bỏ qua: ${res.missing_items.join(", ")}`);
    cursor = r.modified;
    await call("bridge_set_state", "bom_modified", cursor);
  }
  return rows.length;
}
