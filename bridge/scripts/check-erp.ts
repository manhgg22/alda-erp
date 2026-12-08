// Kiểm tra kết nối ERPNext bằng API key của alda-bridge: in công ty, kho, cài đặt hệ thống.
import { erp } from "../src/erp.js";
import { loadCtx } from "../src/handlers.js";

console.log("Công ty:", await erp.list("Company", { fields: ["name", "abbr", "default_currency"] }));
console.log("Kho:", (await erp.list("Warehouse", { fields: ["name"] })).map((w) => w.name).join(" | "));
console.log("Sản xuất:", await erp.method("frappe.client.get_value", { doctype: "Manufacturing Settings", fieldname: ["default_wip_warehouse", "default_fg_warehouse"] }));
console.log("Ngữ cảnh bridge:", await loadCtx());
