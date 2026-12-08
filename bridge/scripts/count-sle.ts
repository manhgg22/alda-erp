// Đếm Stock Ledger Entry trong ERPNext (đối chiếu nhanh với bản sao repo)
import { erp } from "../src/erp.js";
const rows = await erp.list("Stock Ledger Entry", { fields: ["name", "is_cancelled", "item_code", "voucher_type"], limit: 1000 });
console.log("tổng", rows.length, "· đã huỷ", rows.filter((r) => r.is_cancelled).length);
