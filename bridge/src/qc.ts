// QC: phiếu kiểm đã chốt (repo) → Quality Inspection Template + Quality Inspection (submit) bên ERPNext.
//  - Mẫu kiểm  → Quality Inspection Template (+ Quality Inspection Parameter cho từng thông số)
//  - Phiếu kiểm → Quality Inspection, kết quả đạt/không đạt do repo chấm (manual_inspection = 1), ERPNext chỉ lưu lại
//  - Tham chiếu bắt buộc của ERPNext: Purchase Receipt / Stock Entry (kiểm đầu vào), Job Card (trong quá trình + kiểm cuối = công đoạn thử áp)
import { call } from "./db.js";
import { erp, ErpError, type Doc } from "./erp.js";
import type { Ctx } from "./handlers.js";

type Ensure = (ctx: Ctx, entity: string, id: string, linkEntity?: string) => Promise<string>;
type LinkOf = (entity: string, id: string | null | undefined) => Promise<string | undefined>;
type Link = (entity: string, id: string, doctype: string, name: string) => Promise<void>;
type UomFn = (code: string | null | undefined) => Promise<string>;

const payload = (entity: string, id: string) => call<Doc | null>("bridge_qc_payload", entity, id);
const vnDate = (iso?: string | null) => (iso ? new Date(iso) : new Date()).toLocaleDateString("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" });
const OK = "Đạt", NOT_OK = "Không đạt";

async function ensureParameter(name: string): Promise<string> {
  const n = name.trim().slice(0, 140);
  if (!(await erp.tryGet("Quality Inspection Parameter", n))) await erp.insert("Quality Inspection Parameter", { parameter: n, description: n });
  return n;
}

export function qcHandlers(h: { ensure: Ensure; linkOf: LinkOf; link: Link; uom: UomFn }) {
  const { ensure, link } = h;

  // Tiêu chí số cho ERPNext. ERPNext cấm min_value > max_value, nên:
  //  - đủ 2 cận  → min/max (tự chuẩn hoá nếu dữ liệu đảo)
  //  - chỉ cận dưới (vd. "giữ áp ≥ 30 phút") → acceptance_formula, không đặt max = 0
  //  - chỉ cận trên (vd. "độ ô van ≤ 1%") → min 0 .. max
  //  - không cận → ghi nhận số, không ràng buộc
  const numericCriteria = (minRaw: unknown, maxRaw: unknown): Doc => {
    const min = minRaw == null ? null : Number(minRaw);
    const max = maxRaw == null ? null : Number(maxRaw);
    if (min != null && max != null) return { min_value: Math.min(min, max), max_value: Math.max(min, max) };
    if (min != null) return { acceptance_formula: `reading_1 >= ${min}` };
    if (max != null) return { min_value: 0, max_value: max };
    return {};
  };

  // Dòng mẫu của ERPNext từ thông số repo (không chấm điểm ở ERPNext nên chỉ cần mô tả)
  const templateRow = async (p: Doc): Promise<Doc> => {
    const specification = await ensureParameter(p.name);
    if (p.kind === "numeric") return { specification, numeric: 1, ...numericCriteria(p.min_value, p.max_value) };
    if (p.kind === "pass_fail") return { specification, numeric: 0, value: OK };
    // text: ERPNext bắt buộc Acceptance Criteria Value khác rỗng → dùng gợi ý, nếu không có thì mặc định
    const crit = typeof p.hint === "string" && p.hint.trim() ? p.hint.trim().slice(0, 140) : "Ghi nhận theo thực tế";
    return { specification, numeric: 0, value: crit };
  };

  return {
    async qc_template(_ctx: Ctx, id: string) {
      const t = await payload("qc_template", id);
      if (!t) return;
      const name = `${t.code} ${t.name}`.slice(0, 140);
      const rows: Doc[] = [];
      for (const p of t.params as Doc[]) rows.push(await templateRow(p));
      if (await erp.tryGet("Quality Inspection Template", name)) await erp.update("Quality Inspection Template", name, { item_quality_inspection_parameter: rows });
      else await erp.insert("Quality Inspection Template", { quality_inspection_template_name: name, item_quality_inspection_parameter: rows });
      await link("qc_template", id, "Quality Inspection Template", name);
      await call("bridge_qc_synced", "qc_template", id, name, null);
    },

    async qc_inspection(ctx: Ctx, id: string) {
      const q = await payload("qc_inspection", id);
      if (!q || q.status !== "final") return;
      let found = q.erp_name ? await erp.tryGet("Quality Inspection", q.erp_name) : await erp.findBySupabaseId("Quality Inspection", id, [["docstatus", "=", 1]]);
      if (!found) {
        if (!q.ref_name) {
          throw new ErpError(q.target_type === "doc_line"
            ? "Phiếu nhập kho chưa có chứng từ bên ERPNext (chưa ghi sổ) — đồng bộ lại sau khi nhập kho xong"
            : "Chưa có Job Card bên ERPNext để tham chiếu (lệnh sản xuất chưa phát hành / chưa có công đoạn)", 0, false);
        }
        const item = await ensure(ctx, q.item_entity, q.item_id);
        const tpl = await ensure(ctx, "qc_template", q.template_id);
        const readings: Doc[] = [];
        for (const r of q.results as Doc[]) {
          const specification = await ensureParameter(r.name);
          const filled = r.kind === "numeric" ? r.value_num != null : r.kind === "pass_fail" ? r.value_bool != null : !!r.value_text;
          if (!filled) continue;
          if (r.kind === "numeric")
            readings.push({ specification, numeric: 1, manual_inspection: 1, ...numericCriteria(r.min_value, r.max_value), reading_1: String(r.value_num),
              status: r.passed === false ? "Rejected" : "Accepted" });
          else
            readings.push({ specification, numeric: 0, manual_inspection: 1, value: r.kind === "pass_fail" ? OK : "",
              reading_value: r.kind === "pass_fail" ? (r.value_bool ? OK : NOT_OK) : String(r.value_text), reading_1: r.kind === "pass_fail" ? (r.value_bool ? OK : NOT_OK) : String(r.value_text),
              status: r.passed === false ? "Rejected" : "Accepted" });
        }
        const batch = q.item_entity === "material" && q.heat_no ? (await erp.list("Batch", { filters: [["item", "=", item], ["name", "in", [q.heat_no, `${q.heat_no}-${item}`]]], fields: ["name"] }))[0]?.name : undefined;
        const doc = await erp.insert("Quality Inspection", {
          company: ctx.company, report_date: vnDate(q.finalized_at), status: q.result === "pass" ? "Accepted" : "Rejected",
          inspection_type: q.kind === "incoming" ? "Incoming" : q.kind === "final" ? "Outgoing" : "In Process",
          reference_type: q.ref_type, reference_name: q.ref_name, item_code: item, sample_size: Number(q.qty) || 1, batch_no: batch,
          quality_inspection_template: tpl, manual_inspection: 1, readings, verified_by: q.inspector_name ?? undefined,
          remarks: [`${q.code} (ALDA repo)`, q.project_code && `Mã đơn ${q.project_code}`, q.wo_code && `Lệnh ${q.wo_code}`, q.heat_no && `Heat ${q.heat_no}`, q.note].filter(Boolean).join(" — "),
          custom_supabase_id: id, docstatus: 1,
        });
        found = doc;
        // Phiếu này thay phiếu cũ đã chốt (sai) → huỷ Quality Inspection cũ bên ERPNext
        if (q.replaces_erp) {
          const old = await erp.tryGet("Quality Inspection", q.replaces_erp);
          if (old && old.docstatus === 1) await erp.method("frappe.client.cancel", { doctype: "Quality Inspection", name: q.replaces_erp });
        }
      }
      await call("bridge_qc_synced", "qc_inspection", id, found.name, found.status ?? (q.result === "pass" ? "Accepted" : "Rejected"));
    },
  };
}
