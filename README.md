# ALDA — Hệ thống quản lý vận hành sản xuất (bản dựng lại)

Dựng lại từ khảo sát trực tiếp hệ thống gốc `alda-b2m.pages.dev` (đăng nhập, đi qua ~25 màn hình,
ghi lại cột dữ liệu, tab, KPI, luồng nghiệp vụ và các lời gọi API).

| Lớp | Công nghệ |
|---|---|
| Frontend | React 18 + TypeScript + Vite + React Router |
| Backend | Supabase: PostgreSQL 15+, Auth, Row Level Security, Realtime, Edge Functions (Deno) |
| Hosting | Cloudflare Pages (giống bản gốc) |

> **Lưu ý trung thực:** bản gốc là Flutter đã biên dịch — mã nguồn và logic bên trong không đọc được từ web.
> Bản này giữ **đúng cấu trúc, màn hình, cột, luồng và mô hình phân quyền quan sát được**; logic xử lý được viết mới.

---

## 1. Cấu trúc thư mục

```
alda/
├─ backend/
│  ├─ supabase/migrations/      9 file SQL — chạy theo thứ tự (62 bảng, 7 view, RLS cho mọi bảng)
│  ├─ supabase/functions/       admin-create-user (tạo tài khoản bằng service role, phía server)
│  └─ test/                     kiểm thử phân quyền + nghiệp vụ (22 ca) trên Postgres local
└─ frontend/
   ├─ src/lib/                  supabase client, auth + quyền (can(module, action)), định dạng
   ├─ src/config/               menu, danh sách module/hành động, cấu hình các trang danh sách
   ├─ src/components/           Layout (sidebar, Ctrl+K), ListPage, RecordForm, UI
   ├─ src/pages/                các màn hình nghiệp vụ
   └─ public/_redirects         cho Cloudflare Pages (điều hướng SPA)
```

## 2. Cài backend (Supabase)

Cần: tài khoản https://supabase.com, Node 20+, Supabase CLI (`npm i -g supabase`).

```bash
cd backend
supabase login
supabase link --project-ref <mã-project>          # Settings → General → Reference ID
supabase db push                                   # chạy 9 migration
supabase functions deploy admin-create-user        # hàm tạo tài khoản
```

Không dùng CLI? Mở **SQL Editor** trên Supabase, dán lần lượt 9 file trong `supabase/migrations/` theo thứ tự tên.

**Tạo admin đầu tiên:** Authentication → Users → *Add user* (email + mật khẩu), rồi chạy trong SQL Editor:

```sql
update profiles set role_id = 'admin', full_name = 'Tên của bạn' where email = 'email@cua-ban.vn';
```

Từ đó admin tạo các tài khoản khác ngay trong app: **Quản trị → Người dùng → Tạo tài khoản**
(người dùng mới bị buộc đổi mật khẩu tạm ở lần đăng nhập đầu).

## 3. Chạy frontend

```bash
cd frontend
cp .env.example .env.local      # điền VITE_SUPABASE_URL và VITE_SUPABASE_ANON_KEY (Settings → API)
npm install
npm run dev                     # http://localhost:5173
npm run build                   # ra thư mục dist/
```

## 4. Deploy lên Cloudflare Pages

Workers & Pages → Create → Pages → kết nối Git repo (hoặc upload thư mục `dist/`):

- Build command: `npm run build` · Output: `dist` · Root directory: `frontend`
- Environment variables: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`

Khoá `anon/publishable` nằm trong trình duyệt là **bình thường**; an toàn do RLS quyết định.
**Không bao giờ** đưa `service_role` key vào frontend.

---

## 5. Đối chiếu màn hình gốc → bản mới

| Hệ thống gốc (quan sát) | Bản mới | Ghi chú |
|---|---|---|
| Tổng quan: số liệu chính, việc cần xử lý, hoạt động gần đây, lọc 30 ngày | `/` | Số liệu theo quyền người xem |
| Việc của tôi, thông báo | `/viec` | Giao việc, hạn, trạng thái; thông báo realtime |
| Chat nội bộ | `/chat` | Supabase Realtime, nhóm & nhắn riêng |
| Bán hàng: Hợp đồng (Chờ duyệt / Đang hiệu lực / Sắp hết hạn 30 ngày / Bị từ chối), Khách hàng | `/sales`, `/sales/customers`, `/sales/orders` | Luồng duyệt hợp đồng |
| Mua hàng: PR (Chờ tôi duyệt / Đã duyệt chưa mua / Quá hạn), Báo giá, PO | `/purchasing`, `/purchasing/quotes`, `/purchasing/po` | |
| Form PR: Tiêu đề, Kho nhận, Ngày cần, Ưu tiên Thường/Gấp, Lý do, **Dự án căn cứ**, vật tư / **hàng ngoài danh mục**, **lưu nháp tự động**, Gửi duyệt | `/purchasing/pr/new` | Chia số lượng theo dự án, **lấy phần còn thiếu theo BOM** |
| Quản lý dự án — 7 tab: Đơn hàng & dự án, Kiểm tra đơn, Bảng tiến độ, Biểu đồ Gantt, Báo cáo sản lượng, Lỗi & phát sinh, Mẫu tiến độ; KPI: Đang SX / Chờ chuyển kỹ thuật / Giao trong 14 ngày / Trễ hạn / Vướng-tạm dừng | `/projects` | Đủ 7 tab và 5 KPI |
| Sổ cắt vật liệu: Đã cắt / Chờ cắt, tìm theo mã tấm, mã miếng, heat…, Cách cắt, Cắt vật liệu | `/cutting` | |
| Hàn & kiểm tra: Mối hàn / Thợ hàn / WPS | `/production/welding` | Cảnh báo chứng chỉ thợ hàn hết hạn |
| Xuất & điều chuyển (KPI Xuất kho / Điều chuyển / Đang vận chuyển), Nhập kho | `/warehouse/issue`, `/warehouse/receipts` | Số phiếu PN/PX/DC-YYMM-NNNN, **chặn xuất quá tồn** |
| Kiểm kê (số phiếu PK-2612-0001, kho kiểm, người kiểm, số dòng) | `/warehouse/counts` | Nạp tồn sổ sách → đếm → chốt chênh lệch vào sổ kho |
| Tồn kho: Tồn hiện tại / Nhập–xuất–tồn / Theo vị trí; Theo vật tư / Theo kho; Dưới tối thiểu, Hết hàng; Tồn thực tế, Chờ xuất, Khả dụng | `/warehouse/stock` | |
| Truy xuất nguồn gốc: Theo vật tư / Lô-serial / Mã truy vết-heat, dòng thời gian | `/warehouse/trace` | |
| Cài đặt kho: Nhà máy · bộ phận · kho / Vị trí trong kho | `/warehouse/settings` | |
| Thành phẩm, Định mức BOM (BOM thành phẩm / Mẫu BOM theo loại), Vật tư (cây danh mục, NCC chính, Ngừng sử dụng), Đối tác, Nhân sự | `/products`, `/bom`, `/materials`, `/partners`, `/employees` | **Đối tác ẩn MST/SĐT/email… theo quyền** (🔒) như bản gốc |
| Báo cáo & BI: Dashboard (vd "Điều hành"), Câu hỏi, Thư viện mẫu | `/bi` | Tạo câu hỏi kéo-thả đơn giản, biểu đồ cột/bảng |
| Thông báo, Bình chọn, Thưởng (route gốc `/announcements`, `/poll`, `/binhchon`, `/thuong`) | `/announcements`, `/poll`, `/thuong` | Nghiệp vụ suy đoán — cần xác nhận |
| Quản trị: người dùng, phân quyền, nhật ký, cài đặt, thương hiệu | `/admin/*` | Ma trận quyền chỉnh trực tiếp; quyền riêng theo người |
| Trang 403 "Bạn không có quyền truy cập", 404 | Có | |
| Tìm nhanh Ctrl+K | Có | Màn hình, vật tư, PR, số phiếu |

## 6. Phân quyền

- `roles` (vai trò, có kế thừa `base_role`) → `role_permissions` (module × hành động) → `user_perm_overrides` (riêng từng người).
- Hành động: `view, create, edit, delete, approve, export, view_sensitive`.
- Kiểm tra **2 lớp**: frontend ẩn menu/nút theo `can()`; **backend RLS chặn thật** theo `has_perm()` — kể cả khi ai đó gọi API trực tiếp.
- 8 vai trò seed sẵn: Quản trị, Kinh doanh, Mua hàng, Kế toán, Kỹ thuật, Thủ kho, QC, Lái xe (+ Cơ bản). Ma trận là **đề xuất**, admin chỉnh trong app.

## 7. Đã kiểm chứng / chưa kiểm chứng

**Đã kiểm chứng**
- 8 migration chạy sạch trên PostgreSQL 16 (giả lập Supabase), chạy lại lần 2 không lỗi, không nhân đôi dữ liệu seed.
- 22 ca kiểm thử phân quyền + nghiệp vụ đều đạt (`backend/test/10_rls_business_tests.sql`): số chứng từ tự sinh, chặn xuất quá tồn,
  kiểm kê ghi chênh lệch, truy xuất theo heat, ẩn trường nhạy cảm, chặn tự duyệt / tự nâng quyền, PR nháp sửa được – PR đã duyệt không sửa được,
  thông báo duyệt, chat riêng tư theo thành viên, người chưa đăng nhập bị chặn, nhật ký kiểm toán.
- Frontend qua kiểm tra kiểu TypeScript (strict) — 0 lỗi.

**Chưa kiểm chứng** (môi trường dựng không có mạng để cài thư viện)
- Chưa chạy `npm install` / `npm run build` / mở giao diện thật. Lần build đầu có thể lộ vài lỗi nhỏ cần sửa.
- Chưa chạy với PostgREST thật: các truy vấn nhúng quan hệ qua view (vd `partners_v(name)`) cần thử trên Supabase.
- Edge Function chưa deploy thử.

**Chưa làm so với bản gốc**
- `dynamic-ui` (cấu hình giao diện động), giao diện sao lưu/khôi phục, chế độ offline, push notification trên điện thoại, in phiếu PDF.
- Chi tiết trường của các màn hình đang trống dữ liệu ở bản gốc được suy ra theo nghiệp vụ chuẩn.

## 8. Chạy lại kiểm thử backend (máy có PostgreSQL)

```bash
createdb alda_test
psql -d alda_test -f backend/test/00_supabase_stub.sql
for f in backend/supabase/migrations/*.sql; do psql -d alda_test -v ON_ERROR_STOP=1 -f "$f"; done
psql -d alda_test -f backend/test/10_rls_business_tests.sql
```
