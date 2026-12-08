# alda-bridge: cầu nối repo ALDA ↔ ERPNext 16

Phương án C, Hướng 2: **repo là nơi thao tác, ERPNext là sổ gốc** của tồn kho, giá vốn, BOM, Work Order và kế toán.

```
 Web repo (React/Supabase)                         ERPNext 16 (erpnext/compose.yml)
 ─────────────────────────                         ────────────────────────────────
 Danh mục: kho, NCC/KH, vật tư, thành phẩm, dự án ──► Warehouse, Supplier/Customer, Item, Project
 BOM soạn ở repo (cũ)                             ──► BOM NHÁP (kỹ thuật rà rồi Submit = khoá Rev)
 Phiếu nhập từ NCC  [Ghi sổ]                      ──► Purchase Receipt (Heat No. = Batch)
 Phiếu nhập khác / xuất / điều chuyển [Ghi sổ]    ──► Stock Entry (Material Receipt/Issue/Transfer)
 Kiểm kê [Chốt]                                   ──► Stock Entry điều chỉnh (+/−)
 stock_ledger (bản sao, đọc cho báo cáo/truy xuất) ◄── Stock Ledger Entry (kể cả Work Order, PR làm trong ERPNext)
 bom / bom_items (bản sao vật tư lá)              ◄── BOM đã Submit (exploded_items)
```

## Luồng "Ghi sổ"

1. Người dùng bấm **Ghi sổ**. `post_stock_doc` kiểm quyền, kho, vị trí và Heat No. (bắt buộc với vật tư theo lô), rồi kiểm sơ bộ tồn trên bản sao. Phiếu chuyển sang trạng thái `posting` và vào `integration_outbox` (kèm `pg_notify`).
2. Worker nhận ngay (LISTEN, thường dưới 1 giây) và tạo chứng từ ERPNext với `docstatus=1`. **ERPNext kiểm lần cuối**: cấm âm kho, Heat No. phải tồn tại, khoá kỳ…
3. Có hai kết quả:
   - **Thành công**: phiếu chuyển `posted` và ghi `erp_doctype`, `erp_name`. Stock Ledger Entry, có giá vốn Moving Average, được chép về `stock_ledger` và `stock_ledger_costs`.
   - **ERPNext từ chối**: phiếu quay về `draft`, kèm `erp_error` để người lập sửa. Giao diện hiện lý do.
4. Nếu ERPNext tắt hoặc mất mạng, worker tự thử lại, giãn dần (tối đa 8 lần), và không tạo trùng. Mọi chứng từ đều mang `custom_supabase_id`.

`stock_ledger` không còn do repo tự ghi. Các báo cáo cũ (tồn, nhập–xuất–tồn, truy xuất Heat, nhu cầu vật tư dự án) vẫn chạy nguyên, nhưng số liệu là số của ERPNext. Khi ERPNext tính lại giá vốn (sửa hay huỷ chứng từ ngược ngày, Landed Cost), giá trị trong bản sao cũng được cập nhật theo.

## Cài & chạy (máy dev, mọi thứ trên ổ E)

```powershell
# 1. ERPNext 16 (MariaDB + Redis + Frappe), cổng 8080. Volume Docker nằm ở E:\Docker\wsl
cd E:\projects\alda-erp\erpnext
docker compose -p alda-erpnext -f compose.yml up -d     # lần đầu tạo site mất khoảng 5 phút

# 2. Migration Supabase (cột erp_*, outbox, hàm bridge_*)
cd ..\backend; npx supabase migration up

# 3. Bridge
cd ..\bridge
npm install
npm run setup:db        # tạo role Postgres alda_bridge (chỉ EXECUTE hàm bridge_*); mật khẩu ghi vào .env
npm run setup:erpnext   # Setup Wizard (công ty "ALDA Demo", VND, tiếng Việt), Stock Settings, Custom Field, user API
npm run sync:all        # đẩy toàn bộ danh mục hiện có sang ERPNext
npm start               # worker thường trực
```

Các lệnh khác:

| Lệnh | Việc |
|---|---|
| `npm run once` | Chạy một lượt worker rồi thoát |
| `npm run reconcile` | Đối soát tồn repo ↔ ERPNext Bin |
| `npm run retry` | Đẩy lại các việc đồng bộ danh mục/PO đã lỗi (sau khi sửa nguyên nhân, ví dụ thiếu Item Tax Template) |
| `npm run demo:po` | Demo mua hàng xuyên suốt: PO duyệt 2 cấp → Purchase Order ERPNext → nhập theo PO (2 đợt, chặn nhập vượt) → Purchase Invoice có VAT |
| `npm run demo` | Demo end-to-end bằng dữ liệu mẫu. Chạy trước `backend/supabase/demo/gobot_seed.sql` và `erpnext_demo_seed.sql` |
| `npx tsx scripts/check-erp.ts` | Kiểm tra API key, công ty, kho |

- ERPNext: http://localhost:8080. Đăng nhập `Administrator`, mật khẩu là `ERP_ADMIN_PASSWORD` trong `bridge/.env`.
- Frontend: thêm `VITE_ERPNEXT_URL=http://localhost:8080` vào `frontend/.env.local` để phiếu kho có link mở chứng từ ERPNext.

## Luồng mua hàng (PO → nhập kho → hoá đơn)

1. Repo: Mua hàng lập PO, duyệt như cũ. Khi PO chuyển **"Đã gửi NCC"**, trigger đẩy vào outbox.
2. Bridge tạo và submit **Purchase Order** ERPNext: đơn giá, Item Tax Template "VAT 0/5/8/10%" theo từng dòng, dòng thuế "On Net Total" vào tài khoản VAT. Huỷ / đóng PO ở repo thì huỷ / đóng PO ERPNext.
3. Thủ kho mở phiếu nhập, chọn **"Nhập theo PO"**. NCC và kho nhận tự điền, các dòng còn thiếu tự nạp. Hàm `po_receivable` **không trả giá**, thủ kho chỉ nhập số lượng và Heat No.
4. Ghi sổ: repo chặn **nhập vượt** số còn lại của PO. Bridge tạo Purchase Receipt nối `purchase_order` / `purchase_order_item`, giá và thuế lấy từ PO ERPNext. Khi ERPNext xác nhận, repo cộng `po_lines.received_qty`, `pr_lines.received_qty` và đổi PO sang "Nhận một phần" / "Đã nhận".
5. Kế toán vào ERPNext: Purchase Receipt → **Make → Purchase Invoice** (hoặc từ Purchase Order). Công nợ NCC và VAT đầu vào tự lên sổ.

PO đồng bộ lỗi (ví dụ thiếu Item Tax Template): lỗi hiện ở cột `erp_error` của PO. Sửa nguyên nhân rồi chạy `npm run retry`.

## An toàn

- Role Postgres `alda_bridge` **không đọc hay ghi trực tiếp bảng nào**. Nó chỉ gọi 16 hàm `bridge_*`, mỗi hàm tự kiểm `session_user`.
- User ERPNext `alda-bridge@alda.local` chỉ có các role nghiệp vụ (Kho, Mua, Bán, Sản xuất, Dự án, Accounts User), **không có System Manager**.
- `.env` (mật khẩu DB, API key ERPNext) nằm trong `.gitignore`. Không đưa key này vào frontend.

## Ranh giới hiện tại (cần chốt hoặc làm tiếp)

- **Vị trí (bin)**: ERPNext chỉ theo dõi đến cấp kho. Bin vẫn ghi ở bản sao repo theo dòng phiếu.
- **Kiểm kê vật tư theo Heat/Lô**: phiếu kiểm kê chưa ghi Heat. Nếu lệch, bridge từ chối và yêu cầu làm phiếu nhập/xuất điều chỉnh có Heat No.
- **Phiếu nhập không theo PO** vẫn tạo Purchase Receipt độc lập (giá lấy từ đơn giá thủ kho nhập, nếu có).
- **Thành phẩm** (Work Order → kho Thành phẩm) chỉ nằm ở ERPNext. Repo chưa có bảng tồn thành phẩm.
- **Routing, Workstation, Job Card**: đã dùng được trong ERPNext. Chưa chép giờ công Job Card về `production_outputs` của repo.
