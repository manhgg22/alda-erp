# Giao việc: HẠNG MỤC 8 — CỔNG B2B và HẠNG MỤC 9 — DASHBOARD CEO

- Cổng B2B: khách xem tiến độ và hồ sơ.
- Phần "trợ lý AI / bot chị Hương" do thread khác làm trong `E:\alda-tools` và `gobot/`. **KHÔNG làm bot**, chỉ làm dashboard.
  - Có thể chừa sẵn RPC chỉ-đọc cho bot dùng, đặt tiền tố `ai_` nếu hợp lý.
- Dải migration: `backend/supabase/migrations/20261209000800_*.sql` (000810, 000820…).

## Nền đã có
- **Dự án:** projects (mã DA-YYYY-NNNN), project_steps (mốc T0–T9, progress), projects_v, partners, sales_contracts/sales_orders.
- **Mua hàng & kho:**
  - purchase_orders;
  - stock_ledger/stock_ledger_costs: tồn kho và giá trị;
  - product_ledger/product_stock: thành phẩm.
- **Sản xuất:** work_orders/work_orders_v/job_cards (giờ chuẩn vs thực tế), welds, project_issues.
- **Thông báo:** bảng notifications, hàm `notify()`.

**Các agent khác đang làm song song:**

| Module | Dải migration | Nội dung |
|---|---|---|
| QC | 000500 | qc_inspections, NCR, hồ sơ chất lượng theo mã đơn |
| Bán hàng & CRM | 000600 | lead, báo giá, hợp đồng, contract_payment_terms, giao hàng |
| Tài chính | 000700 | đợt thu, hoá đơn, công nợ, lãi lỗ theo mã đơn |

Code của bạn phải PHÒNG THỦ với bảng của họ: dùng to_regclass, hoặc view/hàm chỉ tạo khi bảng tồn tại, hoặc frontend bỏ qua ô số liệu khi RPC lỗi. Ghi rõ trong báo cáo các chỗ cần nối thêm khi họ xong.

## Cần xây
Thiết kế chi tiết do bạn quyết; yêu cầu chặt chẽ, dễ dùng, đẹp.

### 1. Cổng B2B
- **Tài khoản và cách ly dữ liệu:**
  - Role mới `customer` (khách hàng doanh nghiệp) gắn với một partner. Thêm cột liên kết profile ↔ partner; nhiều người được gắn cùng một khách.
  - RLS/RPC bảo đảm khách CHỈ thấy mã đơn của chính mình.
- **Khách xem được:**
  - danh sách đơn;
  - dòng thời gian T0–T9 (kế hoạch/thực tế, % tiến độ);
  - tài liệu và ảnh được nội bộ đánh dấu "chia sẻ cho khách": bản vẽ đã duyệt, biên bản thử áp, hồ sơ chất lượng, biên bản giao hàng. Tạo một bảng tài liệu chia sẻ chung dùng Supabase Storage để các module khác gắn file vào;
  - lịch giao hàng.
- **Khách làm được:**
  - gửi yêu cầu/ý kiến theo mã đơn; người phụ trách đơn nhận thông báo trong app;
  - duyệt bản vẽ online (mốc T4), có ghi người duyệt và thời điểm.
- **Khách không được thấy:** giá vốn, giá mua, thông tin nội bộ, dữ liệu của khách khác.
- **Giao diện:**
  - Riêng ở `/portal`: bố cục gọn, không hiện menu nội bộ, dùng tốt trên điện thoại.
  - Màn hình nội bộ cho Kinh doanh/Quản trị: mời/tạo tài khoản khách gắn partner, chọn tài liệu chia sẻ.

### 2. Dashboard CEO
- **Route và quyền:** `/ceo`, module `ceo_dashboard` cấp cho admin; có thể cấp thêm cho role khác.
- **Nội dung** — một màn hình nhìn toàn công ty theo luồng đơn hàng:
  - **Đơn hàng:** số đơn theo mốc T0–T9 (phễu); đơn trễ hạn / sắp đến hạn trong 14 ngày; đơn bị chặn và lý do.
  - **Sản xuất:** LSX đang chạy, công đoạn đang làm, giờ chuẩn vs thực tế, tải theo trạm.
  - **Kho:** giá trị tồn vật tư, thành phẩm sẵn giao.
  - **Mua hàng:** PO chờ duyệt, PO trễ.
  - **Chất lượng:** tỷ lệ đạt, NCR đang mở (nếu đã có bảng QC).
  - **Tài chính:** doanh thu, phải thu/phải trả quá hạn, lãi lỗ theo mã đơn (nếu đã có bảng Tài chính).
  - Bấm vào số liệu để xem chi tiết theo mã đơn.
- **Dữ liệu:** một RPC tổng hợp (security definer, có kiểm quyền) trả về JSON để màn hình chỉ gọi một lần.
- **Biểu đồ:** dùng thư viện đã có trong `frontend/package.json` (kiểm tra trước). Không thêm thư viện nặng.

### 3. Demo và test
- **Demo** `bridge/scripts/demo-portal.ts` (dữ liệu MẪU):
  1. Tạo tài khoản khách mẫu gắn một partner mẫu, ví dụ khách của DA-2026-0004.
  2. Đăng nhập bằng tài khoản đó: chỉ thấy đơn của mình, không đọc được đơn khác hay giá.
  3. Gửi một yêu cầu; kiểm tra nội bộ nhận được thông báo.
  4. Gọi RPC dashboard bằng admin và in vài số liệu.
- **Cách tạo tài khoản khách:** giống tài khoản thử hiện có — insert `auth.users` + `auth.identities` bằng psql trong container `supabase_db_backend`, mật khẩu bcrypt qua `crypt()` / `gen_salt('bf')`.
- **Test SQL** tự kiểm `backend/test/60_portal_tests.sql`: dữ liệu giữa các khách phải cách ly.
