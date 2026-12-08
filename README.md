# ALDA ERP — Hệ thống quản lý vận hành sản xuất

Clone theo hệ thống gốc `alda-b2m.pages.dev` (Bình áp lực · Nồi hơi · Bồn bể).
**11 cụm:** Tổng quan, Việc của tôi, Chat nội bộ, Bán hàng, Sản xuất, Mua hàng, Kho,
Danh mục, Báo cáo & BI, Nội bộ, Quản trị.

| Lớp | Công nghệ |
|---|---|
| Frontend | React 18 + TypeScript + Vite + React Router |
| Backend | Supabase: PostgreSQL 17, Auth, Row Level Security, Realtime, Edge Functions (Deno) |
| Hosting | Cloudflare Pages |
| Font / Icon | Be Vietnam Pro + Material Icons (subset gốc) — đã kèm trong `frontend/public/fonts` |

---

## 1. Yêu cầu máy cài (cài full)

- **Node.js 20+** (khuyến nghị 22) — https://nodejs.org
- **Docker** — Docker Desktop (Windows/Mac) **hoặc** Docker Engine (Linux / WSL2 Ubuntu)
- **Git**
- Supabase CLI: **không cần cài riêng**, chạy qua `npx -y supabase@latest ...`

> Repo là **private** và đã kèm đầy đủ mã nguồn + logo + font. Chỉ `node_modules/`, `dist/`
> và `.env.local` là không commit (sinh lại khi cài — xem bên dưới).

---

## 2. Lấy mã nguồn

```bash
git clone https://github.com/manhgg22/alda-erp.git
cd alda-erp
```

Cấu trúc:
```
backend/
  supabase/migrations/   42 file SQL (chạy theo thứ tự tên): RBAC/RLS mọi bảng,
                         luồng PR → Báo giá → PO, kho giá vốn + ghi sổ nguyên tử (chặn xuất quá tồn),
                         kiểm kê, truy xuất lô/heat, reports, chat, BI...
  supabase/functions/    admin-create-user (Edge Function tạo tài khoản bằng service role)
  supabase/config.jsonc  cấu hình Supabase local (API 54321, DB 54322, Studio 54323)
  test/                  kiểm thử RLS + nghiệp vụ
frontend/
  src/lib/        supabase client, auth + quyền can(module, action), định dạng, PDF
  src/config/     menu, icons (Material subset), cấu hình bảng (lists), reports
  src/components/ Layout (sidebar, Ctrl+K), ListPage (lọc/cột/phân trang/xuất), RecordForm, UI
  src/pages/      các màn nghiệp vụ (Dashboard, PrForm, PrDetail, Quote*, Purchase*, Stock*, ...)
  public/         logo ALDA, font, manifest
```

---

## 3. Dựng backend (Supabase local)

```bash
cd backend
npx -y supabase@latest start      # lần đầu kéo image + áp tự động cả 42 migration (vài phút)
npx -y supabase@latest status     # in ra URL + API keys
```

Từ `supabase status`, **ghi lại** để điền cho frontend (mục 4):
- `API URL`  → thường `http://127.0.0.1:54321`
- `anon key` → JWT dài

Lệnh hữu ích:
```bash
npx -y supabase@latest stop            # dừng
npx -y supabase@latest db reset        # xoá sạch + áp lại toàn bộ migration
```

### Tạo tài khoản quản trị đầu tiên

Lấy `service_role key` từ `supabase status`, thay vào `SERVICE_KEY`:

```bash
curl -X POST "http://127.0.0.1:54321/auth/v1/admin/users" \
  -H "apikey: SERVICE_KEY" -H "Authorization: Bearer SERVICE_KEY" -H "Content-Type: application/json" \
  -d '{"email":"admin@alda.vn","password":"MatKhau@123","email_confirm":true,"user_metadata":{"full_name":"Quản trị"}}'
```

Nâng quyền admin — mở **Studio** http://127.0.0.1:54323 → SQL Editor (hoặc psql):
```sql
update profiles set role_id='admin', full_name='Quản trị' where email='admin@alda.vn';
```

Sau đó tạo tài khoản khác ngay trong app: **Quản trị → Người dùng → Tạo tài khoản**.

---

## 4. Chạy frontend

```bash
cd frontend
cp .env.example .env.local        # Windows: copy .env.example .env.local
```

Sửa `.env.local`:
```
VITE_SUPABASE_URL=http://127.0.0.1:54321
VITE_SUPABASE_ANON_KEY=<anon key từ supabase status>
```

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # build production → dist/
npm run typecheck  # kiểm kiểu TypeScript
```

Mở trình duyệt → đăng nhập bằng tài khoản admin vừa tạo.

---

## 5. Deploy Cloudflare Pages (tùy chọn)

- Dựng Supabase cloud (supabase.com): `supabase link --project-ref <ref>` → `supabase db push`
  (áp 42 migration) → `supabase functions deploy admin-create-user`.
- Pages: Build `npm run build` · Output `dist` · Root `frontend` · env `VITE_SUPABASE_URL`,
  `VITE_SUPABASE_ANON_KEY` (dùng **anon/publishable** key; **không bao giờ** đưa `service_role` vào frontend — an toàn do RLS).

---

## 6. Phân quyền (RBAC + RLS)

- `roles` → `role_permissions` (module × hành động) → ghi đè theo người.
- Hành động: `view, create, edit, delete, approve, export, view_sensitive`.
- **2 lớp:** frontend ẩn menu/nút theo `can()`; **backend RLS chặn thật** theo `has_perm()`
  kể cả khi gọi API trực tiếp.
- 8 vai trò: Quản trị, Kinh doanh, Mua hàng, Kế toán, Kỹ thuật, Thủ kho, QC, Lái xe (+ Cơ bản).
- Chỉnh ma trận quyền trong app: **Quản trị → Vai trò & phân quyền**.

---

## 7. Ghi chú Windows + WSL

Nếu chạy Supabase trong Docker của **WSL Ubuntu** mà trình duyệt Windows **không gọi được**
`http://127.0.0.1:54321` (WinNAT giữ cổng ở dải động), tạo relay cổng thấp rồi trỏ app sang:

```powershell
# Chạy ở PowerShell (KHÔNG gõ "wsl" trước)
wsl -d Ubuntu-24.04 node -e "const n=require('net');n.createServer(c=>{const u=n.connect(54321,'127.0.0.1');c.pipe(u);u.pipe(c);c.on('error',()=>u.destroy());u.on('error',()=>c.destroy())}).listen(18321,'127.0.0.1',()=>console.log('relay up'))"
```
→ đặt `VITE_SUPABASE_URL=http://127.0.0.1:18321` trong `.env.local`.

---

## 8. Kiểm thử

- Đã audit **FE** (đối chiếu từng màn với bản gốc) và **BE** qua API/RPC theo từng role:
  RLS chặn đúng theo vai trò, chặn ghi trái phép, **chặn xuất quá tồn**, nhập/xuất kho ghi sổ đúng,
  đánh số chứng từ tự động (PR/PO/phiếu kho), luồng gửi–duyệt PR & Hợp đồng, báo cáo chạy.
- Kiểm thử SQL (máy có psql):
  ```bash
  createdb alda_test
  psql -d alda_test -f backend/test/00_supabase_stub.sql
  for f in backend/supabase/migrations/*.sql; do psql -d alda_test -v ON_ERROR_STOP=1 -f "$f"; done
  psql -d alda_test -f backend/test/10_rls_business_tests.sql
  psql -d alda_test -f backend/test/20_erpnext_bridge_tests.sql   # cầu nối ERPNext (tự kiểm, dừng nếu sai)
  ```

## 9. ERPNext 16 — sổ kho, giá vốn, BOM (phương án C · Hướng 2)

Repo là nơi thao tác; **ERPNext 16 giữ sổ gốc** tồn kho + giá vốn + BOM/Work Order + kế toán. Bấm "Ghi sổ" phiếu kho ở repo → `bridge/` tạo chứng từ ERPNext → sổ kho ERPNext chép ngược về `stock_ledger` (báo cáo cũ vẫn chạy).

- Dựng ERPNext: `erpnext/compose.yml` (cổng 8080)
- Cầu nối, cài đặt & demo: [bridge/README.md](bridge/README.md)
- Migration: `backend/supabase/migrations/20261209000100_erpnext_bridge.sql`
