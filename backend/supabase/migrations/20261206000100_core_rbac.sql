-- 0001 — Lõi: hồ sơ người dùng + phân quyền (RBAC) + nhật ký
-- Khớp cấu trúc quan sát được ở hệ thống gốc: roles(id,name,base_role,active,sort),
-- role_permissions(role_id,module,action,allowed), RPC my_perm_overrides, branding_get.

create extension if not exists pgcrypto;

-- ---------- Tổ chức: nhà máy -> bộ phận -> kho -> vị trí ----------
create table if not exists factories (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  name text not null,
  address text,
  created_at timestamptz not null default now()
);

create table if not exists departments (
  id uuid primary key default gen_random_uuid(),
  factory_id uuid references factories(id) on delete set null,
  code text unique not null,          -- vd: NMNK
  name text not null,                 -- Kỹ thuật, Kho, Kinh doanh, Mua hàng, Kế toán, Lái xe, Quản lý chung
  created_at timestamptz not null default now()
);

-- ---------- Vai trò & quyền ----------
create table if not exists roles (
  id text primary key,                -- admin, sales, purchasing, accountant, engineer, warehouse, qc, base
  name text not null,
  base_role text references roles(id),
  active boolean not null default true,
  sort int not null default 0
);

create table if not exists role_permissions (
  role_id text not null references roles(id) on delete cascade,
  module  text not null,              -- xem danh sách module trong 0007_seed
  action  text not null check (action in ('view','create','edit','delete','approve','export','view_sensitive')),
  allowed boolean not null default false,
  primary key (role_id, module, action)
);

create table if not exists profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  code text unique,                   -- NV-0001
  full_name text,
  email text,
  phone text,
  title text,                         -- chức danh
  department_id uuid references departments(id),
  role_id text not null default 'base' references roles(id),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists user_perm_overrides (
  user_id uuid not null references auth.users(id) on delete cascade,
  module  text not null,
  action  text not null,
  allowed boolean not null,
  primary key (user_id, module, action)
);

-- ---------- Hàm quyền ----------
create or replace function my_role() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select role_id from profiles where id = auth.uid() and active), 'none');
$$;

create or replace function is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select my_role() = 'admin';
$$;

-- quyền hiệu lực = ghi đè cá nhân > quyền vai trò > quyền vai trò gốc (base_role)
create or replace function has_perm(p_module text, p_action text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare r text := my_role(); v boolean;
begin
  if r = 'admin' then return true; end if;
  select allowed into v from user_perm_overrides
   where user_id = auth.uid() and module = p_module and action = p_action;
  if found then return v; end if;
  while r is not null loop
    select allowed into v from role_permissions
     where role_id = r and module = p_module and action = p_action;
    if found then return v; end if;
    select base_role into r from roles where id = r;
  end loop;
  return false;
end $$;

-- RPC cho frontend: danh sách quyền ghi đè của tôi
create or replace function my_perm_overrides()
returns table(module text, action text, allowed boolean)
language sql stable security definer set search_path = public as $$
  select module, action, allowed from user_perm_overrides where user_id = auth.uid();
$$;

-- RPC cho frontend: toàn bộ quyền hiệu lực của tôi (gọn để dựng menu/nút)
create or replace function my_permissions()
returns table(module text, action text)
language sql stable security definer set search_path = public as $$
  with recursive chain as (
    select id, base_role, 0 as depth from roles where id = my_role()
    union all
    select r.id, r.base_role, c.depth + 1 from roles r join chain c on r.id = c.base_role
  ),
  role_perm as (
    select distinct on (rp.module, rp.action) rp.module, rp.action, rp.allowed
    from role_permissions rp join chain c on c.id = rp.role_id
    order by rp.module, rp.action, c.depth
  ),
  merged as (
    select coalesce(o.module, rp.module) module, coalesce(o.action, rp.action) action,
           coalesce(o.allowed, rp.allowed) allowed
    from role_perm rp
    full join (select * from user_perm_overrides where user_id = auth.uid()) o
      on o.module = rp.module and o.action = rp.action
  )
  select module, action from merged where allowed;
$$;

-- ---------- Thương hiệu & cài đặt ----------
create table if not exists settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create or replace function branding_get() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce((select value from settings where key = 'branding'),
                  '{"name":"ALDA","tagline":"Quản lý vận hành sản xuất"}'::jsonb);
$$;

-- ---------- Đánh số chứng từ: PREFIX-YYMM-NNNN (vd PK-2612-0001) ----------
create table if not exists doc_sequences (
  prefix text not null,
  period text not null,               -- YYMM
  last_no int not null default 0,
  primary key (prefix, period)
);

create or replace function next_doc_no(p_prefix text) returns text
language plpgsql security definer set search_path = public as $$
declare per text := to_char(now() at time zone 'Asia/Ho_Chi_Minh', 'YYMM'); n int;
begin
  insert into doc_sequences(prefix, period, last_no) values (p_prefix, per, 1)
  on conflict (prefix, period) do update set last_no = doc_sequences.last_no + 1
  returning last_no into n;
  return p_prefix || '-' || per || '-' || lpad(n::text, 4, '0');
end $$;

-- ---------- Nhật ký kiểm toán ----------
create table if not exists audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id uuid default auth.uid(),
  table_name text not null,
  op text not null,                   -- INSERT/UPDATE/DELETE
  row_id text,
  old_data jsonb,
  new_data jsonb
);

create or replace function audit_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into audit_log(table_name, op, row_id, old_data, new_data)
  values (tg_table_name, tg_op,
          case when tg_op = 'DELETE' then to_jsonb(old)->>'id' else to_jsonb(new)->>'id' end,
          case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) end,
          case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) end);
  return coalesce(new, old);
end $$;

-- tạo profile khi có user mới
create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into profiles(id, email, full_name)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'full_name', new.email))
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
for each row execute function handle_new_user();
