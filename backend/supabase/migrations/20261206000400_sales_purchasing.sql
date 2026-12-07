-- 0004 — Bán hàng (hợp đồng, đơn hàng) & Mua hàng (PR, báo giá, PO)

-- ================= BÁN HÀNG =================
create table if not exists sales_contracts (
  id uuid primary key default gen_random_uuid(),
  code text unique,                                   -- HD-2612-0001
  title text not null,                                -- tên hợp đồng
  customer_id uuid not null references partners(id),
  kind text,                                          -- loại hợp đồng
  value numeric default 0,
  valid_from date,
  valid_to date,                                      -- hiệu lực đến
  status text not null default 'pending'
    check (status in ('draft','pending','active','rejected','expired','closed')),
  file_path text,                                     -- file scan trong Storage
  created_by uuid default auth.uid() references profiles(id),
  approved_by uuid references profiles(id),
  approved_at timestamptz,
  created_at timestamptz not null default now()
);

-- "Sắp hết hạn (30 ngày)" là trạng thái tính toán
create or replace view sales_contracts_v with (security_invoker = true) as
select c.*, p.name as customer_name, pr.full_name as created_by_name,
  (c.status = 'active' and c.valid_to is not null
     and c.valid_to <= (now() at time zone 'Asia/Ho_Chi_Minh')::date + 30) as expiring_soon
from sales_contracts c
left join partners_v p on p.id = c.customer_id
left join profiles pr on pr.id = c.created_by;

create table if not exists sales_orders (
  id uuid primary key default gen_random_uuid(),
  code text unique,                                   -- DH-2612-0001
  contract_id uuid references sales_contracts(id),
  customer_id uuid not null references partners(id),
  order_date date not null default (now() at time zone 'Asia/Ho_Chi_Minh')::date,
  due_date date,                                      -- hạn giao
  status text not null default 'draft'
    check (status in ('draft','confirmed','producing','delivered','closed','cancelled')),
  total numeric not null default 0,
  note text,
  created_by uuid default auth.uid() references profiles(id),
  created_at timestamptz not null default now()
);

create table if not exists sales_order_lines (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references sales_orders(id) on delete cascade,
  product_id uuid references products(id),
  description text,
  qty numeric not null check (qty > 0),
  delivered_qty numeric not null default 0,           -- đã giao
  unit_price numeric not null default 0
);

-- ================= MUA HÀNG =================
-- PR: Tiêu đề*, Kho nhận*, Ngày cần hàng*, Ưu tiên (Thường/Gấp), Lý do/mục đích,
--     Dự án căn cứ (tuỳ chọn), dòng vật tư (trong danh mục hoặc "hàng ngoài danh mục").
--     Lưu nháp tự động; Gửi duyệt.
create table if not exists purchase_requests (
  id uuid primary key default gen_random_uuid(),
  code text unique,                                   -- PR-2612-0001
  title text not null,
  warehouse_id uuid not null references warehouses(id),
  need_date date not null,
  priority text not null default 'normal' check (priority in ('normal','urgent')),
  reason text,
  status text not null default 'draft'
    check (status in ('draft','pending','approved','rejected','ordering','done','cancelled')),
  requested_by uuid default auth.uid() references profiles(id),
  approved_by uuid references profiles(id),
  approved_at timestamptz,
  reject_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists pr_lines (
  id uuid primary key default gen_random_uuid(),
  pr_id uuid not null references purchase_requests(id) on delete cascade,
  material_id uuid references materials(id),          -- null = hàng ngoài danh mục
  free_name text,                                     -- tên hàng ngoài danh mục
  free_unit text,
  qty numeric not null check (qty > 0),
  ordered_qty numeric not null default 0,             -- đã đặt (tiến độ mua)
  received_qty numeric not null default 0,            -- đã nhận
  note text,
  check (material_id is not null or free_name is not null)
);

-- Chia số lượng từng dòng cho dự án ("Dự án căn cứ"). Không gắn dự án = mua dự trữ kho.
create table if not exists pr_line_allocations (
  id uuid primary key default gen_random_uuid(),
  pr_line_id uuid not null references pr_lines(id) on delete cascade,
  project_id uuid not null,                           -- FK thêm ở 0005
  qty numeric not null check (qty > 0)
);

create table if not exists quotations (
  id uuid primary key default gen_random_uuid(),
  code text unique,                                   -- BG-2612-0001
  pr_id uuid references purchase_requests(id),
  supplier_id uuid not null references partners(id),
  quote_date date not null default (now() at time zone 'Asia/Ho_Chi_Minh')::date,
  valid_until date,
  status text not null default 'draft' check (status in ('draft','received','selected','rejected')),
  total numeric not null default 0,
  note text,
  created_by uuid default auth.uid() references profiles(id),
  created_at timestamptz not null default now()
);

create table if not exists quotation_lines (
  id uuid primary key default gen_random_uuid(),
  quotation_id uuid not null references quotations(id) on delete cascade,
  pr_line_id uuid references pr_lines(id),
  material_id uuid references materials(id),
  description text,
  qty numeric not null check (qty > 0),
  unit_price numeric not null default 0,
  lead_time_days int
);

create table if not exists purchase_orders (
  id uuid primary key default gen_random_uuid(),
  code text unique,                                   -- PO-2612-0001
  supplier_id uuid not null references partners(id),
  quotation_id uuid references quotations(id),
  warehouse_id uuid references warehouses(id),        -- kho nhận
  order_date date not null default (now() at time zone 'Asia/Ho_Chi_Minh')::date,
  expected_date date,
  status text not null default 'draft'
    check (status in ('draft','pending','approved','sent','partial','received','cancelled')),
  total numeric not null default 0,
  note text,
  created_by uuid default auth.uid() references profiles(id),
  approved_by uuid references profiles(id),
  created_at timestamptz not null default now()
);

create table if not exists po_lines (
  id uuid primary key default gen_random_uuid(),
  po_id uuid not null references purchase_orders(id) on delete cascade,
  pr_line_id uuid references pr_lines(id),
  material_id uuid references materials(id),
  description text,
  qty numeric not null check (qty > 0),
  received_qty numeric not null default 0,
  unit_price numeric not null default 0
);

alter table stock_docs drop constraint if exists stock_docs_po_fk;
alter table stock_docs add constraint stock_docs_po_fk foreign key (po_id) references purchase_orders(id);

-- ---------- Số chứng từ ----------
create or replace function set_doc_code() returns trigger language plpgsql as $$
begin
  if new.code is null then new.code := next_doc_no(tg_argv[0]); end if;
  return new;
end $$;

drop trigger if exists trg_code on sales_contracts;
create trigger trg_code before insert on sales_contracts for each row execute function set_doc_code('HD');
drop trigger if exists trg_code on sales_orders;
create trigger trg_code before insert on sales_orders for each row execute function set_doc_code('DH');
drop trigger if exists trg_code on purchase_requests;
create trigger trg_code before insert on purchase_requests for each row execute function set_doc_code('PR');
drop trigger if exists trg_code on quotations;
create trigger trg_code before insert on quotations for each row execute function set_doc_code('BG');
drop trigger if exists trg_code on purchase_orders;
create trigger trg_code before insert on purchase_orders for each row execute function set_doc_code('PO');

-- ---------- Luồng duyệt ----------
create or replace function submit_pr(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from pr_lines where pr_id = p_id) then
    raise exception 'PR chưa có dòng vật tư';
  end if;
  update purchase_requests set status = 'pending', updated_at = now()
   where id = p_id and status in ('draft','rejected')
     and (requested_by = auth.uid() or has_perm('pr','edit'));
  if not found then raise exception 'Không gửi duyệt được PR này'; end if;
  -- báo cho những người có quyền duyệt PR
  perform notify(p.id, 'PR chờ duyệt', (select code || ' · ' || title from purchase_requests where id = p_id), '/purchasing/pr/' || p_id)
  from profiles p
  where p.active and (p.role_id = 'admin' or exists (
    select 1 from role_permissions rp where rp.role_id = p.role_id and rp.module = 'pr' and rp.action = 'approve' and rp.allowed));
end $$;

create or replace function decide_pr(p_id uuid, p_approve boolean, p_reason text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not has_perm('pr','approve') then raise exception 'Không có quyền duyệt PR'; end if;
  update purchase_requests
     set status = case when p_approve then 'approved' else 'rejected' end,
         approved_by = auth.uid(), approved_at = now(),
         reject_reason = case when p_approve then null else p_reason end,
         updated_at = now()
   where id = p_id and status = 'pending';
  if not found then raise exception 'PR không ở trạng thái chờ duyệt'; end if;
  perform notify(requested_by, case when p_approve then 'PR đã được duyệt' else 'PR bị từ chối' end,
                 code || coalesce(' · ' || p_reason, ''), '/purchasing/pr/' || p_id)
  from purchase_requests where id = p_id;
end $$;

create or replace function decide_contract(p_id uuid, p_approve boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not has_perm('sales','approve') then raise exception 'Không có quyền duyệt hợp đồng'; end if;
  update sales_contracts set status = case when p_approve then 'active' else 'rejected' end,
         approved_by = auth.uid(), approved_at = now()
   where id = p_id and status = 'pending';
  if not found then raise exception 'Hợp đồng không ở trạng thái chờ duyệt'; end if;
end $$;

-- Tiến độ mua của PR (% đã đặt)
create or replace view purchase_requests_v with (security_invoker = true) as
select r.*, w.name as warehouse_name, p.full_name as requested_by_name,
  coalesce((select round(100 * sum(least(ordered_qty, qty)) / nullif(sum(qty),0)) from pr_lines where pr_id = r.id), 0) as progress_pct,
  (r.status in ('approved','ordering') and r.need_date < (now() at time zone 'Asia/Ho_Chi_Minh')::date) as overdue
from purchase_requests r
left join warehouses w on w.id = r.warehouse_id
left join profiles p on p.id = r.requested_by;
