// Xem nhanh trường bắt buộc của doctype ERPNext (dùng khi viết handler)
import { erp } from "../src/erp.js";
for (const dt of process.argv.slice(2)) {
  const m = await erp.method<any>("frappe.desk.form.load.getdoctype", { doctype: dt }).catch((e) => ({ err: String(e) }));
  const docs = (m as any).docs ?? [];
  for (const d of docs) {
    const f = d.fields.filter((x: any) => x.reqd || ["production_capacity","hour_rate","hour_rate_labour","time_in_mins","completed_qty","employee","from_time","to_time","backflush_raw_materials_based_on","job_card_excess_transfer","sequence_id","transfer_material_against","with_operations","fg_completed_qty","skip_transfer","workstation","operation"].includes(x.fieldname))
      .map((x: any) => `${x.fieldname}${x.reqd ? "*" : ""}:${x.fieldtype}${x.options ? "(" + String(x.options).slice(0, 30).replace(/\n/g, "|") + ")" : ""}`);
    console.log(`${d.name} [autoname=${d.autoname ?? ""}]: ${f.join(", ")}`);
  }
}
