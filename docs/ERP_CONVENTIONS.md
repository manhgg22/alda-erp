# ALDA ERP — quy ước chung khi nhiều nhóm làm song song

Đọc hết file này trước khi sửa code. Mọi nhóm làm chung một checkout (`E:\projects\alda-erp`), chung một DB Supabase local và chung một ERPNext. Ghi đè việc của nhau là lỗi nghiêm trọng nhất.

## 1. Kiến trúc (đã chốt với Tổng giám đốc)

- **Web ALDA** (React + Vite + Supabase, `frontend/`) là giao diện duy nhất cho mọi bộ phận.
- **ERPNext 16** là sổ gốc: kho, giá vốn, BOM, sản xuất, chất lượng, bán hàng, kế toán.
  - Chạy ở http://localhost:8080, site `frontend`, công ty "ALDA Demo" (viết tắt ALDA), tiền VND, tiếng Việt.
- **Bridge** (`bridge/`, Node TS) đẩy chứng từ từ repo sang ERPNext qua `integration_outbox`, rồi chép kết quả về.
  - Web không bao giờ gọi ERPNext trực tiếp và không bao giờ chứa API key.
- **Spec bắt buộc:** sơ đồ "Luồng đơn hàng" — một mã đơn **DA-YYYY-NNNN** chạy xuyên suốt 9 hạng mục:
  1. Bán hàng & CRM
  2. Dự án T0–T9
  3. Kỹ thuật
  4. Mua hàng
  5. Kho
  6. Xưởng & QC
  7. Tài chính
  8. Cổng B2B
  9. Dashboard & AI
  - Nền tảng chung: danh mục, phân quyền, phê duyệt, thông báo.
  - Mọi bản ghi nghiệp vụ mới phải gắn được `project_id` (mã đơn) khi có nghĩa.
- **Bối cảnh nghiệp vụ** (chỉ đọc, đã tổng hợp từ phỏng vấn): `E:\ALDA-drive\_context\ALDA_CONTEXT.md`.

## 2. Ai sở hữu file nào

- **Chỉ tạo file mới trong phạm vi của mình.** Không sửa file thuộc module khác. Nếu cần sửa, ghi vào báo cáo cuối để người điều phối làm.
- **Migration:** mỗi nhóm có một dải tên file riêng (xem phần giao việc).
  - Dải các nhóm đang dùng:
    - `20261209000400_*` và `000410_*`: điều phối
    - `000500_*`: QC
    - `000600_*`: Bán hàng
    - `000700_*`: Tài chính
    - `000800_*`: B2B và Dashboard
  - Áp migration bằng `docker exec -i supabase_db_backend psql -U postgres -v ON_ERROR_STOP=1 -q < file.sql`.
  - Migration phải chạy lại được trên DB trống: dùng `if not exists` / `on conflict`.
- **File dùng chung — chỉ được thêm, kiểu append, bằng Edit nhỏ.** Đọc lại file ngay trước khi sửa, không viết lại cả file:
  - `frontend/src/App.tsx`: thêm `<Route>` và import.
  - `frontend/src/config/menu.ts`: thêm mục menu / module.
  - `bridge/src/handlers.ts`: chỉ thêm 1 dòng `Object.assign(HANDLERS, xxxHandlers(...))` ở cuối, cùng import.
  - `bridge/scripts/setup-db.ts`: thêm tên hàm vào mảng `FUNCS`.
  - `bridge/scripts/erp_setup.py`: thêm một khối riêng có tiêu đề `# ---------- <module> ----------`, idempotent.
- **Không đụng:**
  - `bridge/src/worker.ts`, `bridge/src/mirror.ts`, `bridge/src/mfg.ts`.
  - Các migration đã có (sửa bằng migration mới trong dải của mình).
  - Hàm `bridge_failed`, `bridge_apply_sle`, `has_perm`.

## 3. Thêm một loại chứng từ đồng bộ ERPNext

1. Đăng ký entity:
   ```sql
   insert into outbox_entities(entity, module) values ('<entity>','<module>') on conflict do nothing;
   ```
2. Đưa việc vào hàng đợi bằng `perform erp_enqueue('<entity>', id);`, gọi trong RPC hoặc trigger.
3. Hàm payload riêng:
   ```sql
   bridge_<module>_payload(p_entity text, p_id uuid) returns jsonb
   ```
   - Dòng đầu là `perform bridge_guard();`.
   - Sau đó `revoke all ... from public, anon, authenticated`.
   - Thêm tên hàm vào `FUNCS` trong `bridge/scripts/setup-db.ts`, rồi chạy `cd bridge && npm run setup:db`.
4. Hàm nhận kết quả, ví dụ `bridge_<module>_synced(...)`: guard và grant giống bước 3. Gọi `bridge_done(p_outbox)` nếu handler tự đánh dấu xong.
5. Trả lỗi về chứng từ: tạo
   ```sql
   bridge_on_failed_<entity>(p_id uuid, p_error text) returns void
   ```
   `bridge_failed` sẽ tự gọi hàm này.
6. Handler TS nằm ở file riêng `bridge/src/<module>.ts`, theo mẫu `bridge/src/mfg.ts`:
   - Factory nhận `{ ensure, linkOf, link, uom }`.
   - Đăng ký bằng 1 dòng ở cuối `handlers.ts`.
   - Handler phải idempotent: tìm bằng `custom_supabase_id` trước khi tạo.
   - Custom field `custom_supabase_id` đã có trên Quotation, Sales Order, Delivery Note, Sales Invoice, Purchase Invoice, Payment Entry, Quality Inspection, Work Order, BOM, Stock Entry, Purchase Order/Receipt, Item, Customer, Supplier, Project, Warehouse.
   - `custom_supabase_line_id` đã có trên các bảng dòng tương ứng.
7. Lỗi nghiệp vụ (ERPNext từ chối dữ liệu) thì `throw new ErpError(msg, 417, true)` để không retry vô hạn.
8. Chép dữ liệu từ ERPNext về (ví dụ công nợ, trạng thái hoá đơn):
   - Viết hàm `mirrorXxx()` export trong file của mình.
   - **Không** sửa `worker.ts`. Ghi vào báo cáo để người điều phối gắn vào vòng lặp.
   - Muốn chạy thử thì gọi hàm đó từ script demo của mình.

## 4. Chạy thử

- **Không** chạy worker nền (`npm start`). Chỉ dùng `cd bridge && npx tsx src/worker.ts --once`, hoặc gọi `runOnce(ctx)` trong script demo.
  - Nhiều worker chạy cùng lúc thì việc có thể bị worker code cũ nhận rồi đánh lỗi.
- Mỗi module có một script demo `bridge/scripts/demo-<module>.ts`:
  - Đăng nhập bằng tài khoản thử, thao tác qua REST/RPC như web, in ✓/✗ từng bước.
  - Thêm script vào `bridge/package.json` (dùng Edit nhỏ).
  - Mẫu: `bridge/scripts/demo-mfg.ts`, `demo-po.ts`.
- Test SQL tự kiểm cho module của mình: `backend/test/<nn>_<module>_tests.sql`. Mẫu: `20_erpnext_bridge_tests.sql`.
- Kiểm tra kiểu:
  - Frontend: `cd frontend && npx tsc --noEmit -p .`
  - Bridge: `cd bridge && npx tsc --noEmit -p .`
- Tài khoản thử, mật khẩu `Test@12345`:
  - `kinhdoanh@`, `muahang@`, `ketoan@`, `kythuat@`, `qc@`, `thukho@`, `laixe@`, `coban@`, `sanxuat@`, đều đuôi `@alda.vn`.
  - Quản trị: `admin@alda.vn` / `MatKhau@123`.
- ERPNext: secrets nằm trong `bridge/.env`. **Không** in secrets ra log, không chép vào code hay tài liệu.

## 5. Phân quyền

- Quyền là các dòng `role_permissions(role_id, module, action, allowed)`.
  - Kiểm tra bằng `has_perm('<module>', '<action>')` trong RPC (`security definer`) và trong RLS.
  - Action dùng: `view`, `create`, `update`, `delete`, `approve`, `export`.
  - Frontend kiểm bằng `useAuth().can(module, action)`.
- Role hiện có:
  - `admin`, `sales`, `purchasing`, `accountant`, `engineer`, `qc`, `warehouse`, `driver`, `base`.
  - `production` (Quản đốc / Tổ trưởng) mới thêm.
  - Muốn thêm role thì `insert into roles ... on conflict do nothing`.
- Ghi dữ liệu qua RPC `security definer`:
  - Kiểm quyền và trạng thái ở đầu hàm.
  - Bảng nghiệp vụ mới: `revoke insert, update, delete from authenticated`.
  - Đọc qua RLS `has_perm(...,'view')`.
- **Giá và tiền là dữ liệu nhạy cảm.** Role không có `prices:view` (thủ kho, xưởng, QC, lái xe) không được thấy giá ở bất kỳ API nào.

## 6. Giao diện

- Trang mới đặt ở `frontend/src/pages/<Module>*.tsx`.
- Dùng component có sẵn: `components/ui.tsx` (`PageHeader`, `Tabs`, `Modal`, `Empty`, `ErrorBox`…), `components/ListPage.tsx`, `components/ErpStatus.tsx`, `lib/format.ts`.
- Màn hình dùng ở xưởng hoặc kho phải dùng được trên điện thoại: nút to, ít chữ.
- Toàn bộ chữ trên giao diện bằng tiếng Việt.
- Tên chứng từ ERPNext hiện kèm link `erpDocUrl()` từ `components/ErpStatus.tsx`.

## 7. Dữ liệu và an toàn

- Demo chỉ dùng **dữ liệu mẫu** (mã `MAU-…`). Không dùng tên khách thật, tên người thật hay tài khoản thật.
  - Không dùng sheet "ALDA_Tài khoản".
  - Không ghi nhận xét cá nhân/gia đình vào demo hay tài liệu.
- **Zalo:** hiện chỉ được ĐỌC tin. Không gửi tin, không tạo nhóm.
  - "Thông báo Zalo" làm dưới dạng hàng đợi thông báo có kênh `zalo` ở trạng thái **tắt**, chờ Tổng giám đốc cho phép.
  - Thông báo trong app dùng hàm `notify(user_id, title, body, link)` có sẵn.
- Không commit git (người điều phối sẽ gom).
- Không xoá dữ liệu của module khác.
- Ổ C gần đầy, mọi thứ cài thêm phải để trên ổ E.

## 8. Báo cáo cuối (bắt buộc)

Kết thúc bằng một báo cáo ngắn bằng tiếng Việt, gồm:
- Đã làm gì: bảng, RPC, màn hình, handler.
- Lệnh demo/test và kết quả thật: dán vài dòng ✓/✗.
- File đã tạo/sửa.
- Việc cần người điều phối làm: gắn mirror vào worker, sửa file của module khác…
- Còn thiếu hoặc rủi ro.
