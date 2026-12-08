// Liệt kê fieldname của một doctype (lọc theo từ khoá) — dùng khi viết setup/handler
import { erp } from "../src/erp.js";
const [dt, kw = ""] = process.argv.slice(2);
const m = await erp.method<any>("frappe.desk.form.load.getdoctype", { doctype: dt });
for (const f of m.docs[0].fields) if (`${f.fieldname} ${f.label}`.toLowerCase().includes(kw.toLowerCase()))
  console.log(`${f.fieldname} | ${f.label} | ${f.fieldtype} | default=${f.default ?? ""}`);
