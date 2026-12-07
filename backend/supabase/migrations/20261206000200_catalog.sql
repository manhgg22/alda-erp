-- 0002 — Danh mục: đơn vị, vật tư, thành phẩm, BOM, đối tác, kho & vị trí

create table if not exists units (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,          -- cái, kg, m, tấm, bộ
  name text
);

create table if not exists material_categories (   -- cây danh mục vật tư (panel trái)
  id uuid primary key default gen_random_uuid(),
  parent_id uuid references material_categories(id) on delete cascade,
  name text not null,
  sort int not null default 0
);

-- Kho thuộc bộ phận; vị trí (bin) thuộc kho
create table if not exists warehouses (
  id uuid primary key default gen_random_uuid(),
  department_id uuid references departments(id),
  code text unique not null,          -- KHO NK
  name text not null,                 -- Nguyên Khê Kho
  address text,
  active boolean not null default true
);

create table if not exists bin_locations (
  id uuid primary key default gen_random_uuid(),
  warehouse_id uuid not null references warehouses(id) on delete cascade,
  code text not null,                 -- A-01-02
  name text,
  unique (warehouse_id, code)
);

-- Đối tác: NCC + khách hàng. Cột nhạy cảm bị ẩn theo quyền (xem view partners_v)
create table if not exists partners (
  id uuid primary key default gen_random_uuid(),
  code text unique,                   -- DT-0107
  name text not null,
  kind text not null default 'supplier' check (kind in ('supplier','customer','both')),
  owner_id uuid references profiles(id),       -- người phụ trách
  tax_code text,                      -- nhạy cảm
  contact_name text,                  -- nhạy cảm
  phone text,                         -- nhạy cảm
  email text,                         -- nhạy cảm
  city text,                          -- nhạy cảm
  province text,                      -- nhạy cảm
  address text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists materials (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,          -- VT-00001
  name text not null,
  spec text,                          -- dòng phụ dưới tên
  category_id uuid references material_categories(id),
  kind text not null default 'material' check (kind in ('material','consumable','tool','other')), -- phân loại
  unit_id uuid references units(id),
  main_supplier_id uuid references partners(id),   -- NCC chính
  min_stock numeric not null default 0,
  track_lot boolean not null default false,        -- quản lý theo lô/serial/heat
  active boolean not null default true,            -- false = Ngừng sử dụng
  created_at timestamptz not null default now()
);

create table if not exists product_types (         -- loại thành phẩm (dùng cho "Mẫu BOM theo loại")
  id uuid primary key default gen_random_uuid(),
  name text unique not null
);

create table if not exists products (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  name text not null,
  type_id uuid references product_types(id),
  spec text,                          -- thông số
  ref_price numeric,                  -- giá tham khảo
  unit_id uuid references units(id),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists bom (                   -- BOM thành phẩm
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references products(id) on delete cascade,
  version text not null default 'v1',
  is_active boolean not null default true,
  note text,
  created_at timestamptz not null default now(),
  unique (product_id, version)
);

create table if not exists bom_templates (         -- Mẫu BOM theo loại
  id uuid primary key default gen_random_uuid(),
  type_id uuid references product_types(id) on delete cascade,
  name text not null,
  note text
);

create table if not exists bom_items (
  id uuid primary key default gen_random_uuid(),
  bom_id uuid references bom(id) on delete cascade,
  template_id uuid references bom_templates(id) on delete cascade,
  material_id uuid not null references materials(id),
  qty numeric not null check (qty > 0),
  note text,
  check ((bom_id is not null) <> (template_id is not null))
);

-- Hệ số / định mức chi phí (route /factors ở hệ thống gốc)
create table if not exists cost_factors (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  name text not null,
  value numeric not null default 1,
  unit text,
  note text
);

-- Nhân sự (có thể không có tài khoản đăng nhập, vd lái xe)
create table if not exists employees (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,          -- NV-0001
  full_name text not null,
  department_id uuid references departments(id),  -- tổ / bộ phận
  title text,                         -- chức danh
  phone text,
  user_id uuid unique references profiles(id),     -- liên kết tài khoản (nếu có)
  status text not null default 'working' check (status in ('working','leave','quit')),
  created_at timestamptz not null default now()
);

-- View đối tác có che trường nhạy cảm.
-- Chạy với quyền chủ view (không dùng security_invoker) để người không có view_sensitive
-- vẫn đọc được phần công khai; bảng gốc partners chỉ mở SELECT cho người có view_sensitive (xem 0006).
create or replace view partners_v as
select p.id, p.code, p.name, p.kind, p.owner_id, p.address, p.active, p.created_at,
  case when has_perm('catalog','view_sensitive') then p.tax_code end     as tax_code,
  case when has_perm('catalog','view_sensitive') then p.contact_name end as contact_name,
  case when has_perm('catalog','view_sensitive') then p.phone end        as phone,
  case when has_perm('catalog','view_sensitive') then p.email end        as email,
  case when has_perm('catalog','view_sensitive') then p.city end         as city,
  case when has_perm('catalog','view_sensitive') then p.province end     as province,
  has_perm('catalog','view_sensitive') as sensitive_visible
from partners p
where has_perm('catalog','view') or has_perm('sales','view') or has_perm('purchasing','view');
