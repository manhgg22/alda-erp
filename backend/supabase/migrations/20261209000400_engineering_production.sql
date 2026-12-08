-- 0047 — Gói KỸ THUẬT + SẢN XUẤT trên web ALDA, sổ gốc ở ERPNext 16
--
--  Kỹ thuật : Trạm (Workstation) → Quy trình công đoạn (Routing) → BOM có phiên bản, gửi duyệt → duyệt → ERPNext BOM (submit)
--  Sản xuất : Lệnh sản xuất (Work Order) từ dự án → cấp vật tư theo Heat (Material Transfer for Manufacture)
--             → báo công đoạn (Job Card) trên điện thoại → hoàn thành (Manufacture) → tồn thành phẩm
--  Mọi chứng từ ERPNext do bridge tạo; repo chỉ giữ bản sao để hiển thị và kiểm soát luồng.

-- ============ Role mới: Sản xuất (Quản đốc / Tổ trưởng) ============
insert into roles(id, name, base_role, active, sort) values ('production', 'Sản xuất (Quản đốc / Tổ trưởng)', 'base', true, 45)
on conflict (id) do nothing;
insert into departments(code, name, factory_id) select 'SX', 'Sản xuất', (select factory_id from departments limit 1) where not exists (select 1 from departments where name = 'Sản xuất');

-- Module mới:  engineering (BOM, quy trình, trạm, bản vẽ) · mfg (lệnh sản xuất) · mfg.report (báo công đoạn)
insert into role_permissions(role_id, module, action, allowed) values
  ('engineer','engineering','view',true), ('engineer','engineering','create',true), ('engineer','engineering','update',true),
  ('engineer','engineering','approve',false),
  ('engineer','mfg','view',true), ('engineer','mfg','create',true), ('engineer','mfg','update',true), ('engineer','mfg.report','create',false),
  ('production','engineering','view',true),
  ('production','mfg','view',true), ('production','mfg','update',true), ('production','mfg.report','create',true),
  ('production','projects','view',true), ('production','projects.cutting','view',true), ('production','projects.cutting','create',true),
  ('production','projects.cutting','update',true), ('production','projects.welding','view',true), ('production','projects.welding','create',true),
  ('production','projects.welding','update',true), ('production','materials','view',true), ('production','warehouse','view',true),
  ('qc','engineering','view',true), ('qc','mfg','view',true),
  ('warehouse','mfg','view',true), ('warehouse','engineering','view',false),
  ('sales','mfg','view',true), ('purchasing','mfg','view',true), ('purchasing','engineering','view',true),
  ('accountant','mfg','view',true), ('accountant','engineering','view',true)
on conflict do nothing;

-- ============ Trạm làm việc ============
create table workstations (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  name text not null,
  capacity int not null default 1 check (capacity > 0),     -- số vị trí làm song song
  hour_rate numeric not null default 0 check (hour_rate >= 0), -- đơn giá giờ máy + nhân công (giá thành)
  bay text,                                                  -- nhịp xưởng
  note text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- ============ Quy trình công đoạn ============
create table routings (
  id uuid primary key default gen_random_uuid(),
  code text unique,
  name text not null unique,
  product_type_id uuid references product_types(id),
  note text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger trg_code before insert on routings for each row execute function set_doc_code('QT');
create table routing_ops (
  id uuid primary key default gen_random_uuid(),
  routing_id uuid not null references routings(id) on delete cascade,
  seq int not null,
  name text not null,                                   -- vd: Gá chỏm thân
  workstation_id uuid not null references workstations(id),
  hours numeric not null check (hours > 0),             -- giờ chuẩn / 1 sản phẩm
  note text,
  unique (routing_id, seq)
);

-- ============ BOM: phiên bản + duyệt ============
alter table bom
  add column status text not null default 'draft' check (status in ('draft','pending','approved','rejected','obsolete')),
  add column routing_id uuid references routings(id),
  add column qty numeric not null default 1 check (qty > 0),
  add column created_by uuid default auth.uid() references profiles(id),
  add column submitted_by uuid references profiles(id), add column submitted_at timestamptz,
  add column approved_by uuid references profiles(id), add column approved_at timestamptz,
  add column reject_reason text, add column erp_error text,
  add column updated_at timestamptz not null default now();
update bom set status = case when erp_name is not null and is_active then 'approved'
                             when erp_name is not null then 'obsolete' else 'draft' end;

-- Mọi thay đổi BOM qua hàm bom_* (kiểm quyền + trạng thái). Mẫu BOM theo loại (template_id) vẫn sửa trực tiếp.
drop trigger if exists bom_erp_guard on bom;
drop trigger if exists bom_items_erp_guard on bom_items;
drop function if exists protect_erp_bom();
create function protect_bom() returns trigger language plpgsql as $$
begin
  if current_user in ('anon','authenticated') then
    if tg_table_name = 'bom' or (case when tg_op = 'DELETE' then old.bom_id else new.bom_id end) is not null
       or (tg_op = 'UPDATE' and old.bom_id is not null) then
      raise exception 'BOM chỉ sửa trong màn hình Định mức BOM (nháp → gửi duyệt). BOM đã duyệt muốn đổi thì tạo phiên bản mới.';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger bom_guard before insert or update or delete on bom for each row execute function protect_bom();
create trigger bom_items_guard before insert or update or delete on bom_items for each row execute function protect_bom();

-- ============ Lệnh sản xuất ============
create table work_orders (
  id uuid primary key default gen_random_uuid(),
  code text unique,                                     -- LSX-2612-0001
  project_id uuid references projects(id),
  product_id uuid not null references products(id),
  bom_id uuid not null references bom(id),
  qty numeric not null check (qty > 0),
  planned_start date, due_date date,
  source_warehouse_id uuid references warehouses(id),   -- kho vật tư
  wip_warehouse_id uuid references warehouses(id),      -- xưởng (đang sản xuất)
  fg_warehouse_id uuid references warehouses(id),       -- kho thành phẩm
  status text not null default 'draft'
    check (status in ('draft','releasing','released','in_process','completed','stopped','cancelling','cancelled')),
  produced_qty numeric not null default 0,
  transferred_qty numeric not null default 0,           -- số bộ vật tư đã cấp
  note text,
  erp_name text unique, erp_status text, erp_error text,
  created_by uuid default auth.uid() references profiles(id),
  released_by uuid references profiles(id), released_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger trg_code before insert on work_orders for each row execute function set_doc_code('LSX');

create table work_order_items (                         -- vật tư cần theo BOM (bản sao required_items ERPNext)
  work_order_id uuid not null references work_orders(id) on delete cascade,
  material_id uuid not null references materials(id),
  required_qty numeric not null default 0,
  transferred_qty numeric not null default 0,
  consumed_qty numeric not null default 0,
  primary key (work_order_id, material_id)
);

create table job_cards (                                -- phiếu công đoạn (bản sao Job Card ERPNext)
  id uuid primary key default gen_random_uuid(),
  work_order_id uuid not null references work_orders(id) on delete cascade,
  erp_name text unique not null,
  seq int not null default 0,
  operation text not null,
  workstation_id uuid references workstations(id),
  workstation text,
  for_qty numeric not null default 0,
  completed_qty numeric not null default 0,
  planned_hours numeric not null default 0,
  actual_hours numeric not null default 0,
  status text not null default 'Open',                  -- Open / Work In Progress / Completed / Cancelled (ERPNext)
  started_at timestamptz, completed_at timestamptz,
  synced_at timestamptz not null default now()
);
create index job_cards_wo_idx on job_cards(work_order_id, seq);

create table job_card_logs (                            -- báo công đoạn từ xưởng → bridge ghi time log vào Job Card
  id uuid primary key default gen_random_uuid(),
  job_card_id uuid not null references job_cards(id) on delete cascade,
  from_time timestamptz not null,
  to_time timestamptz not null,
  completed_qty numeric not null default 0 check (completed_qty >= 0),
  workers int not null default 1 check (workers > 0),
  note text,
  status text not null default 'posting' check (status in ('posting','posted','failed')),
  erp_error text,
  reported_by uuid default auth.uid() references profiles(id),
  created_at timestamptz not null default now(),
  check (to_time > from_time)
);

create table wo_completions (                           -- hoàn thành / nhập kho thành phẩm (Stock Entry Manufacture)
  id uuid primary key default gen_random_uuid(),
  work_order_id uuid not null references work_orders(id) on delete cascade,
  qty numeric not null check (qty > 0),
  status text not null default 'posting' check (status in ('posting','posted','failed')),
  erp_name text, erp_error text,
  reported_by uuid default auth.uid() references profiles(id),
  created_at timestamptz not null default now()
);

-- Tồn thành phẩm (bản sao SLE của Item thành phẩm)
create table product_ledger (
  id bigint generated always as identity primary key,
  at timestamptz not null,
  product_id uuid not null references products(id),
  warehouse_id uuid not null references warehouses(id),
  qty numeric not null,
  unit_cost numeric not null default 0,
  value numeric not null default 0,
  project_id uuid references projects(id),
  work_order_id uuid references work_orders(id),
  erp_sle text unique not null,
  erp_voucher_type text, erp_voucher_no text
);
create or replace view product_stock with (security_invoker = true) as
select l.product_id, p.code, p.name, l.warehouse_id, w.code as warehouse_code, w.name as warehouse_name,
       sum(l.qty) as on_hand, sum(l.value) as stock_value
from product_ledger l join products p on p.id = l.product_id join warehouses w on w.id = l.warehouse_id
group by 1,2,3,4,5,6 having sum(l.qty) <> 0;

-- Phiếu kho cấp vật tư cho lệnh sản xuất
alter table stock_docs add column work_order_id uuid references work_orders(id);

-- Kho xưởng & kho thành phẩm (tạo nếu chưa có; trigger erp_sync sẽ tạo bên ERPNext)
insert into warehouses(code, name) select 'XUONG', 'Xưởng — đang sản xuất' where not exists (select 1 from warehouses where code = 'XUONG');
insert into warehouses(code, name) select 'KHO TP', 'Kho thành phẩm' where not exists (select 1 from warehouses where code = 'KHO TP');

-- ============ Quyền đọc (RLS) ============
alter table workstations enable row level security;
alter table routings enable row level security;
alter table routing_ops enable row level security;
alter table work_orders enable row level security;
alter table work_order_items enable row level security;
alter table job_cards enable row level security;
alter table job_card_logs enable row level security;
alter table wo_completions enable row level security;
alter table product_ledger enable row level security;
revoke all on workstations, routings, routing_ops, work_orders, work_order_items, job_cards, job_card_logs, wo_completions, product_ledger
  from anon, authenticated;
grant select on workstations, routings, routing_ops, work_orders, work_order_items, job_cards, job_card_logs, wo_completions, product_ledger
  to authenticated;
grant select on product_stock to authenticated;
create policy ws_read on workstations for select to authenticated using (has_perm('engineering','view') or has_perm('mfg','view'));
create policy rt_read on routings for select to authenticated using (has_perm('engineering','view') or has_perm('mfg','view'));
create policy rto_read on routing_ops for select to authenticated using (has_perm('engineering','view') or has_perm('mfg','view'));
create policy wo_read on work_orders for select to authenticated using (has_perm('mfg','view') or has_perm('warehouse','view'));
create policy woi_read on work_order_items for select to authenticated using (has_perm('mfg','view') or has_perm('warehouse','view'));
create policy jc_read on job_cards for select to authenticated using (has_perm('mfg','view'));
create policy jcl_read on job_card_logs for select to authenticated using (has_perm('mfg','view'));
create policy woc_read on wo_completions for select to authenticated using (has_perm('mfg','view'));
create policy pl_read on product_ledger for select to authenticated using (has_perm('mfg','view') or has_perm('warehouse','view') or has_perm('sales','view'));

-- ============ Outbox: thực thể mới ============
alter table integration_outbox drop constraint integration_outbox_entity_check;
alter table integration_outbox add constraint integration_outbox_entity_check check (entity in
  ('unit','category','warehouse','partner','material','product','project','bom','stock_doc','stocktake','purchase_order',
   'workstation','routing','work_order','job_log','wo_completion'));
create trigger erp_sync after insert or update on workstations for each row execute function erp_enqueue_trigger('workstation');

-- ============ Kỹ thuật: trạm & quy trình ============
create function engineering_guard(p_action text) returns void language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not has_perm('engineering', p_action) then raise exception 'Không có quyền Kỹ thuật (%)', p_action; end if;
end $$;

create function workstation_save(p_id uuid, p_row jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare id_ uuid := coalesce(p_id, gen_random_uuid());
begin
  perform engineering_guard(case when exists (select 1 from workstations where id = p_id) then 'update' else 'create' end);
  insert into workstations(id, code, name, capacity, hour_rate, bay, note, active)
  values (id_, upper(btrim(p_row->>'code')), btrim(p_row->>'name'), coalesce((p_row->>'capacity')::int, 1), coalesce((p_row->>'hour_rate')::numeric, 0),
          nullif(p_row->>'bay',''), nullif(p_row->>'note',''), coalesce((p_row->>'active')::boolean, true))
  on conflict (id) do update set code = excluded.code, name = excluded.name, capacity = excluded.capacity, hour_rate = excluded.hour_rate,
    bay = excluded.bay, note = excluded.note, active = excluded.active;
  return id_;
end $$;

create function routing_save(p_id uuid, p_head jsonb, p_ops jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare id_ uuid := coalesce(p_id, gen_random_uuid()); x jsonb; n int := 0;
begin
  perform engineering_guard(case when exists (select 1 from routings where id = p_id) then 'update' else 'create' end);
  if jsonb_array_length(coalesce(p_ops, '[]')) = 0 then raise exception 'Quy trình phải có ít nhất 1 công đoạn'; end if;
  insert into routings(id, name, product_type_id, note, active)
  values (id_, btrim(p_head->>'name'), nullif(p_head->>'product_type_id','')::uuid, nullif(p_head->>'note',''), coalesce((p_head->>'active')::boolean, true))
  on conflict (id) do update set name = excluded.name, product_type_id = excluded.product_type_id, note = excluded.note, active = excluded.active, updated_at = now();
  delete from routing_ops where routing_id = id_;
  for x in select value from jsonb_array_elements(p_ops) loop
    n := n + 1;
    insert into routing_ops(routing_id, seq, name, workstation_id, hours, note)
    values (id_, n, btrim(x->>'name'), (x->>'workstation_id')::uuid, (x->>'hours')::numeric, nullif(x->>'note',''));
  end loop;
  perform erp_enqueue('routing', id_);
  return id_;
end $$;

-- ============ Kỹ thuật: BOM ============
create function bom_save(p_id uuid, p_head jsonb, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b bom; id_ uuid := coalesce(p_id, gen_random_uuid()); x jsonb; rev int;
begin
  select * into b from bom where id = p_id for update;
  if found then
    perform engineering_guard('update');
    if b.status not in ('draft','rejected') then raise exception 'BOM % đang ở trạng thái "%" — chỉ sửa được bản nháp hoặc bị từ chối', b.version, b.status; end if;
    update bom set routing_id = nullif(p_head->>'routing_id','')::uuid, qty = coalesce((p_head->>'qty')::numeric, qty),
                   note = nullif(p_head->>'note',''), updated_at = now() where id = id_;
  else
    perform engineering_guard('create');
    if not exists (select 1 from products where id = (p_head->>'product_id')::uuid) then raise exception 'Chưa chọn thành phẩm'; end if;
    select count(*) + 1 into rev from bom where product_id = (p_head->>'product_id')::uuid;
    insert into bom(id, product_id, version, is_active, status, routing_id, qty, note)
    values (id_, (p_head->>'product_id')::uuid, 'Rev ' || rev, false, 'draft', nullif(p_head->>'routing_id','')::uuid,
            coalesce((p_head->>'qty')::numeric, 1), nullif(p_head->>'note',''));
  end if;
  if p_items is not null then
    delete from bom_items where bom_id = id_;
    for x in select value from jsonb_array_elements(p_items) loop
      if coalesce((x->>'qty')::numeric, 0) <= 0 then raise exception 'Số lượng định mức phải > 0'; end if;
      insert into bom_items(bom_id, material_id, qty, note) values (id_, (x->>'material_id')::uuid, (x->>'qty')::numeric, nullif(x->>'note',''));
    end loop;
  end if;
  return (select to_jsonb(bom) from bom where id = id_);
end $$;

create function bom_new_revision(p_from uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare src bom; id_ uuid := gen_random_uuid(); rev int;
begin
  perform engineering_guard('create');
  select * into src from bom where id = p_from;
  if not found then raise exception 'Không thấy BOM'; end if;
  if exists (select 1 from bom where product_id = src.product_id and status in ('draft','pending','rejected')) then
    raise exception 'Thành phẩm này đã có một BOM nháp/chờ duyệt — sửa bản đó thay vì tạo thêm';
  end if;
  select count(*) + 1 into rev from bom where product_id = src.product_id;
  insert into bom(id, product_id, version, is_active, status, routing_id, qty, note)
  values (id_, src.product_id, 'Rev ' || rev, false, 'draft', src.routing_id, src.qty, 'Từ ' || src.version);
  insert into bom_items(bom_id, material_id, qty, note) select id_, material_id, qty, note from bom_items where bom_id = p_from;
  return id_;
end $$;

create function bom_action(p_id uuid, p_action text, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b bom;
begin
  select * into b from bom where id = p_id for update;
  if not found then raise exception 'Không thấy BOM'; end if;
  if p_action = 'submit' then
    perform engineering_guard('create');
    if b.status not in ('draft','rejected') then raise exception 'Chỉ gửi duyệt được bản nháp'; end if;
    if not exists (select 1 from bom_items where bom_id = p_id) then raise exception 'BOM chưa có vật tư'; end if;
    update bom set status = 'pending', submitted_by = auth.uid(), submitted_at = now(), reject_reason = null, updated_at = now() where id = p_id;
    perform notify(p.id, 'BOM chờ duyệt', (select code from products where id = b.product_id) || ' · ' || b.version, '/bom?bom=' || p_id)
      from profiles p where p.active and (p.role_id = 'admin' or exists (select 1 from role_permissions r where r.role_id = p.role_id
        and r.module = 'engineering' and r.action = 'approve' and r.allowed));
  elsif p_action in ('approve','reject') then
    perform engineering_guard('approve');
    if b.status <> 'pending' then raise exception 'BOM không ở trạng thái chờ duyệt'; end if;
    if p_action = 'reject' then
      if nullif(btrim(p_reason), '') is null then raise exception 'Cần ghi lý do từ chối'; end if;
      update bom set status = 'rejected', reject_reason = p_reason, updated_at = now() where id = p_id;
    else
      update bom set status = 'approved', approved_by = auth.uid(), approved_at = now(), erp_error = null, updated_at = now() where id = p_id;
      perform erp_enqueue('bom', p_id);   -- bridge tạo + submit BOM ERPNext, rồi đặt hiệu lực
    end if;
    if b.submitted_by is not null then
      perform notify(b.submitted_by, case when p_action = 'approve' then 'BOM đã duyệt' else 'BOM bị từ chối' end,
                     b.version || coalesce(' · ' || p_reason, ''), '/bom?bom=' || p_id);
    end if;
  elsif p_action = 'recall' then
    perform engineering_guard('create');
    if b.status <> 'pending' then raise exception 'Chỉ rút lại được BOM đang chờ duyệt'; end if;
    update bom set status = 'draft', updated_at = now() where id = p_id;
  elsif p_action = 'delete' then
    perform engineering_guard('update');
    if b.status not in ('draft','rejected') then raise exception 'Chỉ xoá được bản nháp'; end if;
    delete from bom_items where bom_id = p_id;
    delete from bom where id = p_id;
    return null;
  else raise exception 'Thao tác không hợp lệ: %', p_action;
  end if;
  return (select to_jsonb(bom) from bom where id = p_id);
end $$;

-- ============ Sản xuất: lệnh sản xuất ============
create function mfg_guard(p_module text, p_action text) returns void language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not has_perm(p_module, p_action) then raise exception 'Không có quyền (% %)', p_module, p_action; end if;
end $$;

create function wo_save(p_id uuid, p_head jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w work_orders; id_ uuid := coalesce(p_id, gen_random_uuid()); b bom; prj projects;
begin
  perform mfg_guard('mfg', 'create');
  select * into w from work_orders where id = p_id for update;
  if found and w.status <> 'draft' then raise exception 'Lệnh % đã phát hành, không sửa được', w.code; end if;
  select * into prj from projects where id = nullif(p_head->>'project_id','')::uuid;
  select * into b from bom where id = coalesce(nullif(p_head->>'bom_id','')::uuid,
    (select id from bom where product_id = coalesce(nullif(p_head->>'product_id','')::uuid, prj.product_id) and is_active and status = 'approved' limit 1));
  if b.id is null then raise exception 'Thành phẩm chưa có BOM đã duyệt — Kỹ thuật cần duyệt BOM trước'; end if;
  if b.status <> 'approved' or b.erp_name is null then raise exception 'BOM % chưa duyệt xong bên ERPNext', b.version; end if;
  insert into work_orders(id, project_id, product_id, bom_id, qty, planned_start, due_date, source_warehouse_id, wip_warehouse_id, fg_warehouse_id, note)
  values (id_, prj.id, b.product_id, b.id, coalesce((p_head->>'qty')::numeric, prj.qty, 1),
          nullif(p_head->>'planned_start','')::date, coalesce(nullif(p_head->>'due_date','')::date, prj.due_date),
          coalesce(nullif(p_head->>'source_warehouse_id','')::uuid, (select id from warehouses where code = 'KHO NK')),
          coalesce(nullif(p_head->>'wip_warehouse_id','')::uuid, (select id from warehouses where code = 'XUONG')),
          coalesce(nullif(p_head->>'fg_warehouse_id','')::uuid, (select id from warehouses where code = 'KHO TP')),
          nullif(p_head->>'note',''))
  on conflict (id) do update set project_id = excluded.project_id, product_id = excluded.product_id, bom_id = excluded.bom_id, qty = excluded.qty,
    planned_start = excluded.planned_start, due_date = excluded.due_date, source_warehouse_id = excluded.source_warehouse_id,
    wip_warehouse_id = excluded.wip_warehouse_id, fg_warehouse_id = excluded.fg_warehouse_id, note = excluded.note, updated_at = now();
  return (select to_jsonb(work_orders) from work_orders where id = id_);
end $$;

create function wo_action(p_id uuid, p_action text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w work_orders;
begin
  select * into w from work_orders where id = p_id for update;
  if not found then raise exception 'Không thấy lệnh sản xuất'; end if;
  if p_action = 'release' then
    perform mfg_guard('mfg', 'create');
    if w.status <> 'draft' then raise exception 'Lệnh không ở trạng thái nháp'; end if;
    if (select status from bom where id = w.bom_id) <> 'approved' then raise exception 'BOM của lệnh không còn hiệu lực — chọn BOM mới'; end if;
    update work_orders set status = 'releasing', released_by = auth.uid(), released_at = now(), erp_error = null, updated_at = now() where id = p_id;
    update projects set status = 'producing' where id = w.project_id and status in ('planning','waiting_tech');
    perform erp_enqueue('work_order', p_id);
  elsif p_action = 'cancel' then
    perform mfg_guard('mfg', 'create');
    if w.status = 'draft' then update work_orders set status = 'cancelled', updated_at = now() where id = p_id;
    elsif w.status in ('released','stopped') and w.produced_qty = 0 and w.transferred_qty = 0 then
      update work_orders set status = 'cancelling', updated_at = now() where id = p_id;
      perform erp_enqueue('work_order', p_id);
    else raise exception 'Lệnh đã cấp vật tư hoặc có thành phẩm — không huỷ được, dùng "Dừng"';
    end if;
  elsif p_action in ('stop','resume') then
    perform mfg_guard('mfg', 'update');
    if p_action = 'stop' and w.status not in ('released','in_process') then raise exception 'Chỉ dừng được lệnh đang chạy'; end if;
    if p_action = 'resume' and w.status <> 'stopped' then raise exception 'Lệnh không ở trạng thái dừng'; end if;
    update work_orders set status = case when p_action = 'stop' then 'stopped' else 'released' end, updated_at = now() where id = p_id;
    perform erp_enqueue('work_order', p_id);
  elsif p_action = 'retry' then
    perform mfg_guard('mfg', 'create');
    if w.erp_error is null then raise exception 'Lệnh không có lỗi đồng bộ'; end if;
    update work_orders set status = case when erp_name is null then 'releasing' else status end, erp_error = null, updated_at = now() where id = p_id;
    perform erp_enqueue('work_order', p_id);
  else raise exception 'Thao tác không hợp lệ: %', p_action;
  end if;
  return (select to_jsonb(work_orders) from work_orders where id = p_id);
end $$;

-- Phiếu cấp vật tư (nháp) cho lệnh: phần còn thiếu theo BOM, kho nguồn → xưởng. Thủ kho điền Heat rồi Ghi sổ.
create function wo_issue_draft(p_wo uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare w work_orders; d uuid := gen_random_uuid();
begin
  if auth.uid() is null or not (has_perm('warehouse.out','create') or has_perm('warehouse','create') or has_perm('mfg','update')) then
    raise exception 'Không có quyền lập phiếu cấp vật tư';
  end if;
  select * into w from work_orders where id = p_wo;
  if w.status not in ('released','in_process') then raise exception 'Lệnh chưa phát hành sang ERPNext'; end if;
  if not exists (select 1 from work_order_items where work_order_id = p_wo and required_qty > transferred_qty) then
    raise exception 'Lệnh đã cấp đủ vật tư';
  end if;
  insert into stock_docs(id, doc_type, from_warehouse_id, to_warehouse_id, project_id, work_order_id, reason, status)
  values (d, 'transfer', w.source_warehouse_id, w.wip_warehouse_id, w.project_id, p_wo, 'Cấp vật tư cho ' || w.code, 'draft');
  insert into stock_doc_lines(doc_id, material_id, qty)
  select d, material_id, required_qty - transferred_qty from work_order_items where work_order_id = p_wo and required_qty > transferred_qty;
  return d;
end $$;

-- Báo công đoạn (tổ trưởng / quản đốc)
create function job_report(p_job uuid, p_from timestamptz, p_to timestamptz, p_qty numeric, p_workers int default 1, p_note text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare j job_cards; w work_orders; id_ uuid; done numeric;
begin
  perform mfg_guard('mfg.report', 'create');
  select * into j from job_cards where id = p_job for update;
  if not found then raise exception 'Không thấy phiếu công đoạn'; end if;
  select * into w from work_orders where id = j.work_order_id;
  if w.status not in ('released','in_process') then raise exception 'Lệnh % không ở trạng thái đang sản xuất', w.code; end if;
  if j.status in ('Completed','Cancelled') then raise exception 'Công đoạn "%" đã đóng', j.operation; end if;
  if p_to <= p_from then raise exception 'Giờ kết thúc phải sau giờ bắt đầu'; end if;
  if p_to > now() + interval '10 minutes' then raise exception 'Không báo trước giờ hiện tại'; end if;
  select coalesce(sum(completed_qty), 0) into done from job_card_logs where job_card_id = p_job and status <> 'failed';
  if greatest(j.completed_qty, done) + coalesce(p_qty, 0) > j.for_qty then
    raise exception 'Báo vượt số lượng: công đoạn cần %, đã báo %', j.for_qty, greatest(j.completed_qty, done);
  end if;
  -- Công đoạn trước phải xong trước (đúng thứ tự quy trình)
  if coalesce(p_qty, 0) > 0 and exists (select 1 from job_cards x where x.work_order_id = j.work_order_id and x.seq < j.seq
              and x.status <> 'Cancelled' and x.completed_qty < greatest(j.completed_qty, done) + p_qty) then
    raise exception 'Công đoạn trước chưa hoàn thành đủ số lượng';
  end if;
  insert into job_card_logs(job_card_id, from_time, to_time, completed_qty, workers, note)
  values (p_job, p_from, p_to, coalesce(p_qty, 0), coalesce(p_workers, 1), nullif(p_note, '')) returning id into id_;
  perform erp_enqueue('job_log', id_);
  return id_;
end $$;

-- Hoàn thành & nhập kho thành phẩm
create function wo_complete(p_wo uuid, p_qty numeric) returns uuid
language plpgsql security definer set search_path = public as $$
declare w work_orders; id_ uuid; ready numeric;
begin
  perform mfg_guard('mfg', 'update');
  select * into w from work_orders where id = p_wo for update;
  if w.status not in ('released','in_process') then raise exception 'Lệnh không ở trạng thái đang sản xuất'; end if;
  if exists (select 1 from wo_completions where work_order_id = p_wo and status = 'posting') then raise exception 'Đang có một lần nhập kho chờ ERPNext xác nhận'; end if;
  if coalesce(p_qty, 0) <= 0 or w.produced_qty + p_qty > w.qty then raise exception 'Số lượng hoàn thành vượt lệnh (lệnh %, đã nhập %)', w.qty, w.produced_qty; end if;
  select min(completed_qty) into ready from job_cards where work_order_id = p_wo and status <> 'Cancelled';
  if ready is not null and w.produced_qty + p_qty > ready then
    raise exception 'Mới hoàn thành % sản phẩm ở tất cả công đoạn — chưa nhập kho được %', ready, w.produced_qty + p_qty;
  end if;
  if w.transferred_qty < w.produced_qty + p_qty and exists (select 1 from work_order_items where work_order_id = p_wo) then
    raise exception 'Chưa cấp đủ vật tư cho % sản phẩm (đã cấp % bộ)', w.produced_qty + p_qty, w.transferred_qty;
  end if;
  insert into wo_completions(work_order_id, qty) values (p_wo, p_qty) returning id into id_;
  perform erp_enqueue('wo_completion', id_);
  return id_;
end $$;

-- Nhu cầu vật tư của lệnh so với tồn hiện có (để lập PR phần thiếu)
create function wo_shortage(p_wo uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform mfg_guard('mfg', 'view');
  return coalesce((select jsonb_agg(jsonb_build_object('material_id', i.material_id, 'code', m.code, 'name', m.name, 'unit', u.code,
      'need', i.required_qty - i.transferred_qty, 'on_hand', coalesce(s.qty, 0),
      'short', greatest(0, i.required_qty - i.transferred_qty - coalesce(s.qty, 0))) order by m.code)
    from work_order_items i join materials m on m.id = i.material_id left join units u on u.id = m.unit_id
    join work_orders w on w.id = i.work_order_id
    left join lateral (select sum(qty) qty from stock_ledger where material_id = i.material_id and warehouse_id = w.source_warehouse_id) s on true
    where i.work_order_id = p_wo and i.required_qty > i.transferred_qty), '[]');
end $$;

-- Danh sách lệnh (một lần gọi cho màn hình)
create or replace view work_orders_v with (security_invoker = true) as
select w.*, p.code as product_code, p.name as product_name, pr.code as project_code, pr.name as project_name, b.version as bom_version,
  (select count(*) from job_cards j where j.work_order_id = w.id) as ops_total,
  (select count(*) from job_cards j where j.work_order_id = w.id and j.status = 'Completed') as ops_done,
  (select coalesce(sum(j.planned_hours), 0) from job_cards j where j.work_order_id = w.id) as planned_hours,
  (select coalesce(sum(j.actual_hours), 0) from job_cards j where j.work_order_id = w.id) as actual_hours,
  (select j.operation from job_cards j where j.work_order_id = w.id and j.status <> 'Completed' order by j.seq limit 1) as current_op
from work_orders w join products p on p.id = w.product_id left join projects pr on pr.id = w.project_id left join bom b on b.id = w.bom_id;
grant select on work_orders_v to authenticated;

-- ============ Hàm cho bridge ============
create function bridge_mfg_payload(p_entity text, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  perform bridge_guard();
  case p_entity
  when 'workstation' then select to_jsonb(w) into r from workstations w where id = p_id;
  when 'routing' then
    select to_jsonb(rt) || jsonb_build_object('ops', coalesce((select jsonb_agg(jsonb_build_object('seq', o.seq, 'name', o.name, 'hours', o.hours,
        'workstation_id', o.workstation_id, 'workstation', w.name) order by o.seq) from routing_ops o join workstations w on w.id = o.workstation_id
        where o.routing_id = rt.id), '[]')) into r from routings rt where id = p_id;
  when 'bom' then
    select to_jsonb(b) || jsonb_build_object('product_code', pr.code,
      'items', coalesce((select jsonb_agg(jsonb_build_object('material_id', i.material_id, 'code', m.code, 'qty', i.qty, 'unit', u.code) order by m.code)
                           from bom_items i join materials m on m.id = i.material_id left join units u on u.id = m.unit_id where i.bom_id = b.id), '[]'),
      'ops', coalesce((select jsonb_agg(jsonb_build_object('seq', o.seq, 'name', o.name, 'hours', o.hours, 'workstation_id', o.workstation_id) order by o.seq)
                         from routing_ops o where o.routing_id = b.routing_id), '[]'),
      'routing_erp', (select erp_name from erp_links where entity = 'routing' and entity_id = b.routing_id))
      into r from bom b join products pr on pr.id = b.product_id where b.id = p_id;
  when 'work_order' then
    select to_jsonb(w) || jsonb_build_object('bom_erp', b.erp_name, 'product_code', p.code) into r
      from work_orders w join bom b on b.id = w.bom_id join products p on p.id = w.product_id where w.id = p_id;
  when 'job_log' then
    select to_jsonb(l) || jsonb_build_object('job_erp', j.erp_name, 'for_qty', j.for_qty,
      'logged_qty', (select coalesce(sum(completed_qty), 0) from job_card_logs x where x.job_card_id = j.id and x.status <> 'failed'),
      'work_order_status', w.status) into r
      from job_card_logs l join job_cards j on j.id = l.job_card_id join work_orders w on w.id = j.work_order_id where l.id = p_id;
  when 'wo_completion' then
    select to_jsonb(c) || jsonb_build_object('wo_erp', w.erp_name, 'wo_code', w.code) into r
      from wo_completions c join work_orders w on w.id = c.work_order_id where c.id = p_id;
  else raise exception 'entity không hỗ trợ: %', p_entity;
  end case;
  return r;
end $$;

-- BOM repo đã submit bên ERPNext → hiệu lực, BOM cũ của thành phẩm → hết hiệu lực
create function bridge_bom_synced(p_bom uuid, p_erp text) returns void
language plpgsql security definer set search_path = public as $$
declare b bom;
begin
  perform bridge_guard();
  select * into b from bom where id = p_bom for update;
  update bom set is_active = false, status = case when status = 'approved' then 'obsolete' else status end
    where product_id = b.product_id and id <> p_bom and (is_active or status = 'approved');
  update bom set erp_name = p_erp, erp_status = 'Default', erp_synced_at = now(), erp_error = null, is_active = true where id = p_bom;
  perform bridge_link('bom', p_bom, 'BOM', p_erp);
end $$;

-- Work Order ERPNext → bản sao (trạng thái, số lượng, vật tư cần)
create function bridge_apply_wo(p_wo jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w work_orders; x jsonb; mat uuid; st text; missing text[] := '{}';
begin
  perform bridge_guard();
  select * into w from work_orders where id = nullif(p_wo->>'custom_supabase_id','')::uuid or erp_name = p_wo->>'name' limit 1 for update;
  if not found then return jsonb_build_object('skipped', p_wo->>'name'); end if;
  st := case
    when (p_wo->>'docstatus')::int = 2 then 'cancelled'
    when p_wo->>'status' = 'Completed' then 'completed'
    when p_wo->>'status' = 'Stopped' then 'stopped'
    when p_wo->>'status' = 'In Process' then 'in_process'
    when (p_wo->>'docstatus')::int = 1 then 'released'
    else w.status end;
  update work_orders set erp_name = p_wo->>'name', erp_status = p_wo->>'status', erp_error = null,
    status = case when w.status in ('cancelling') and st <> 'cancelled' then w.status else st end,
    produced_qty = coalesce((p_wo->>'produced_qty')::numeric, produced_qty),
    transferred_qty = coalesce((p_wo->>'material_transferred_for_manufacturing')::numeric, transferred_qty),
    updated_at = now() where id = w.id;
  for x in select value from jsonb_array_elements(coalesce(p_wo->'required_items', '[]')) loop
    select entity_id into mat from erp_links where entity = 'material' and erp_doctype = 'Item' and erp_name = x->>'item_code';
    if mat is null then missing := missing || (x->>'item_code'); continue; end if;
    insert into work_order_items(work_order_id, material_id, required_qty, transferred_qty, consumed_qty)
    values (w.id, mat, (x->>'required_qty')::numeric, coalesce((x->>'transferred_qty')::numeric, 0), coalesce((x->>'consumed_qty')::numeric, 0))
    on conflict (work_order_id, material_id) do update set required_qty = excluded.required_qty,
      transferred_qty = excluded.transferred_qty, consumed_qty = excluded.consumed_qty;
  end loop;
  perform bridge_link('work_order', w.id, 'Work Order', p_wo->>'name');
  -- Tiến độ dự án: bước "Gia công" theo % công đoạn đã xong
  if w.project_id is not null then
    update project_steps s set progress = least(100, round(100.0 * coalesce((p_wo->>'produced_qty')::numeric, 0) / nullif(w.qty, 0))),
      actual_start = coalesce(actual_start, (now() at time zone 'Asia/Ho_Chi_Minh')::date),
      actual_end = case when st = 'completed' then (now() at time zone 'Asia/Ho_Chi_Minh')::date else actual_end end
      where s.project_id = w.project_id and (s.name ilike '%gia công%' or s.name ilike 'T8%');
  end if;
  return jsonb_build_object('work_order', w.id, 'status', st, 'missing_items', missing);
end $$;

create function bridge_apply_job_cards(p_rows jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare x jsonb; w uuid; ws uuid; n int := 0;
begin
  perform bridge_guard();
  for x in select value from jsonb_array_elements(p_rows) loop
    select entity_id into w from erp_links where entity = 'work_order' and erp_name = x->>'work_order';
    if w is null then continue; end if;
    select entity_id into ws from erp_links where entity = 'workstation' and erp_name = x->>'workstation';
    insert into job_cards(work_order_id, erp_name, seq, operation, workstation_id, workstation, for_qty, completed_qty, planned_hours, actual_hours,
                          status, started_at, completed_at, synced_at)
    values (w, x->>'name', coalesce((x->>'sequence_id')::int, (x->>'idx')::int, 0), x->>'operation', ws, x->>'workstation',
            coalesce((x->>'for_quantity')::numeric, 0), coalesce((x->>'total_completed_qty')::numeric, 0),
            coalesce((x->>'planned_hours')::numeric, 0), coalesce((x->>'total_time_in_mins')::numeric, 0) / 60.0,
            case when (x->>'docstatus')::int = 2 then 'Cancelled' when (x->>'docstatus')::int = 1 then 'Completed' else coalesce(x->>'status', 'Open') end,
            (x->>'actual_start_date')::timestamp at time zone 'Asia/Ho_Chi_Minh', (x->>'actual_end_date')::timestamp at time zone 'Asia/Ho_Chi_Minh', now())
    on conflict (erp_name) do update set seq = excluded.seq, operation = excluded.operation, workstation_id = excluded.workstation_id,
      workstation = excluded.workstation, for_qty = excluded.for_qty, completed_qty = excluded.completed_qty,
      planned_hours = case when excluded.planned_hours > 0 then excluded.planned_hours else job_cards.planned_hours end,
      actual_hours = excluded.actual_hours, status = excluded.status, started_at = excluded.started_at, completed_at = excluded.completed_at, synced_at = now();
    n := n + 1;
  end loop;
  return n;
end $$;

create function bridge_mfg_posted(p_entity text, p_id uuid, p_erp text, p_outbox bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform bridge_guard();
  if p_entity = 'job_log' then update job_card_logs set status = 'posted', erp_error = null where id = p_id;
  elsif p_entity = 'wo_completion' then update wo_completions set status = 'posted', erp_name = p_erp, erp_error = null where id = p_id;
  end if;
  perform bridge_done(p_outbox);
end $$;

-- Thất bại: trả lỗi về đúng chứng từ để người dùng thấy và sửa
create or replace function bridge_failed(p_outbox bigint, p_error text) returns void
language plpgsql security definer set search_path = public as $$
declare o integration_outbox;
begin
  perform bridge_guard();
  update integration_outbox set status = 'failed', done_at = now(), last_error = left(p_error, 2000) where id = p_outbox returning * into o;
  if o.entity = 'stock_doc' then
    update stock_docs set status = 'draft', erp_error = left(p_error, 1000), updated_at = clock_timestamp() where id = o.entity_id and status = 'posting';
  elsif o.entity = 'stocktake' then
    update stocktakes set status = 'counting', erp_error = left(p_error, 1000) where id = o.entity_id and status = 'posting';
  elsif o.entity = 'purchase_order' then
    update purchase_orders set erp_error = left(p_error, 1000) where id = o.entity_id;
  elsif o.entity = 'bom' then
    update bom set erp_error = left(p_error, 1000) where id = o.entity_id;
  elsif o.entity = 'work_order' then
    update work_orders set erp_error = left(p_error, 1000),
      status = case status when 'releasing' then 'draft' when 'cancelling' then 'released' else status end, updated_at = now() where id = o.entity_id;
  elsif o.entity = 'job_log' then
    update job_card_logs set status = 'failed', erp_error = left(p_error, 1000) where id = o.entity_id;
  elsif o.entity = 'wo_completion' then
    update wo_completions set status = 'failed', erp_error = left(p_error, 1000) where id = o.entity_id;
  end if;
end $$;

-- Mirror SLE: thêm thành phẩm (product_ledger) + gắn lệnh sản xuất; vật tư giữ như cũ
create or replace function bridge_apply_sle(p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare x jsonb; mat uuid; prod uuid; wh uuid; line uuid; doc uuid; proj uuid; wo uuid; src text; ins int := 0; upd int := 0; skip int := 0; lid bigint;
  dl stock_doc_lines; sl stocktake_lines;
begin
  perform bridge_guard();
  for x in select value from jsonb_array_elements(p_rows) loop
    select id into lid from stock_ledger where erp_sle = x->>'name';
    if lid is not null then
      update stock_ledger_costs set unit_cost = greatest(0, coalesce((x->>'valuation_rate')::numeric, 0)),
             value = coalesce((x->>'stock_value_difference')::numeric, 0) where ledger_id = lid;
      upd := upd + 1; continue;
    end if;
    if exists (select 1 from product_ledger where erp_sle = x->>'name') then
      update product_ledger set unit_cost = greatest(0, coalesce((x->>'valuation_rate')::numeric, 0)),
             value = coalesce((x->>'stock_value_difference')::numeric, 0) where erp_sle = x->>'name';
      upd := upd + 1; continue;
    end if;
    select entity_id into wh  from erp_links where entity = 'warehouse' and erp_doctype = 'Warehouse' and erp_name = x->>'warehouse';
    select entity_id into proj from erp_links where entity = 'project' and erp_doctype = 'Project' and erp_name = x->>'project';
    select entity_id into wo from erp_links where entity = 'work_order' and erp_name = nullif(x->>'work_order','');
    select entity_id into mat from erp_links where entity = 'material' and erp_doctype = 'Item' and erp_name = x->>'item_code';
    if mat is null then
      select entity_id into prod from erp_links where entity = 'product' and erp_doctype = 'Item' and erp_name = x->>'item_code';
      if prod is null or wh is null then skip := skip + 1; continue; end if;
      insert into product_ledger(at, product_id, warehouse_id, qty, unit_cost, value, project_id, work_order_id, erp_sle, erp_voucher_type, erp_voucher_no)
      values (coalesce((x->>'posting_datetime')::timestamp at time zone 'Asia/Ho_Chi_Minh', now()), prod, wh, (x->>'actual_qty')::numeric,
              greatest(0, coalesce((x->>'valuation_rate')::numeric, 0)), coalesce((x->>'stock_value_difference')::numeric, 0),
              coalesce(proj, (select project_id from work_orders where id = wo)), wo, x->>'name', x->>'voucher_type', x->>'voucher_no');
      ins := ins + 1; continue;
    end if;
    if wh is null then skip := skip + 1; continue; end if;
    select entity_id into line from erp_links where entity in ('stock_doc_line','stocktake_line') and erp_name = x->>'voucher_detail_no'
      and erp_doctype in ('Stock Entry Detail','Purchase Receipt Item') limit 1;
    select entity_id into doc from erp_links where entity = 'stock_doc' and erp_name = x->>'voucher_no' limit 1;
    dl := null; sl := null;
    if doc is not null then select * into dl from stock_doc_lines where id = line; end if;
    if doc is null and line is not null then select * into sl from stocktake_lines where id = line; end if;
    src := case
      when doc is not null then (select doc_type from stock_docs where id = doc)
      when sl.id is not null or x->>'voucher_type' = 'Stock Reconciliation' then 'stocktake'
      when x->>'voucher_type' in ('Purchase Receipt','Purchase Invoice') then 'receipt'
      when x->>'voucher_type' in ('Delivery Note','Sales Invoice') then 'issue'
      when x->>'purpose' in ('Material Transfer','Material Transfer for Manufacture') then 'transfer'
      when (x->>'actual_qty')::numeric > 0 then 'receipt' else 'issue' end;
    insert into stock_ledger(at, doc_id, doc_line_id, source, material_id, warehouse_id, bin_id, qty, lot_no, serial_no, heat_no,
                             erp_sle, erp_voucher_type, erp_voucher_no, project_id)
    values (coalesce((x->>'posting_datetime')::timestamp at time zone 'Asia/Ho_Chi_Minh', now()), doc, dl.id, src, mat, wh,
            case when (x->>'actual_qty')::numeric < 0 then coalesce(dl.from_bin_id, sl.bin_id) else coalesce(dl.to_bin_id, sl.bin_id) end,
            (x->>'actual_qty')::numeric,
            coalesce(dl.lot_no, nullif(x->>'lot_no','')), coalesce(dl.serial_no, nullif(x->>'serial_no','')), coalesce(dl.heat_no, nullif(x->>'heat_no','')),
            x->>'name', x->>'voucher_type', x->>'voucher_no',
            coalesce(proj, (select project_id from stock_docs where id = doc), (select project_id from work_orders where id = wo)))
    returning id into lid;
    insert into stock_ledger_costs(ledger_id, unit_cost, value)
    values (lid, greatest(0, coalesce((x->>'valuation_rate')::numeric, 0)), coalesce((x->>'stock_value_difference')::numeric, 0));
    ins := ins + 1;
  end loop;
  return jsonb_build_object('inserted', ins, 'updated', upd, 'skipped', skip);
end $$;

-- BOM soạn trực tiếp trong ERPNext vẫn chép về được (trạng thái approved/obsolete), giữ tên phiên bản của repo
create or replace function bridge_apply_bom(p_bom jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare prod uuid; b uuid; x jsonb; mat uuid; missing text[] := '{}'; active boolean;
begin
  perform bridge_guard();
  select entity_id into prod from erp_links where entity = 'product' and erp_doctype = 'Item' and erp_name = p_bom->>'item';
  if prod is null then return jsonb_build_object('skipped', 'product not linked: ' || (p_bom->>'item')); end if;
  active := coalesce((p_bom->>'is_active')::boolean, false) and coalesce((p_bom->>'is_default')::boolean, false) and (p_bom->>'docstatus')::int = 1;
  select id into b from bom where erp_name = p_bom->>'name'
     or (erp_name is null and id::text = nullif(p_bom->>'custom_supabase_id','')) limit 1;
  if active then
    update bom set is_active = false, status = case when status = 'approved' then 'obsolete' else status end
     where product_id = prod and id is distinct from b and (is_active or status = 'approved');
  end if;
  if b is null then
    insert into bom(product_id, version, is_active, status, qty, note, erp_name, erp_status, erp_synced_at)
    values (prod, p_bom->>'name', active, case when active then 'approved' else 'obsolete' end, coalesce((p_bom->>'quantity')::numeric, 1),
            'Soạn trong ERPNext ' || (p_bom->>'name'), p_bom->>'name', p_bom->>'status', now()) returning id into b;
  else
    update bom set is_active = active, erp_name = p_bom->>'name', erp_status = p_bom->>'status', erp_synced_at = now(),
                   status = case when (p_bom->>'docstatus')::int = 2 or not active then (case when status in ('approved') then 'obsolete' else status end)
                                 else 'approved' end where id = b;
  end if;
  delete from bom_items where bom_id = b;
  for x in select value from jsonb_array_elements(coalesce(p_bom->'exploded_items', '[]')) loop
    select entity_id into mat from erp_links where entity = 'material' and erp_doctype = 'Item' and erp_name = x->>'item_code';
    if mat is null then missing := missing || (x->>'item_code'); continue; end if;
    insert into bom_items(bom_id, material_id, qty, note)
    values (b, mat, (x->>'stock_qty')::numeric / greatest(coalesce((p_bom->>'quantity')::numeric, 1), 0.000001), null)
    on conflict do nothing;
  end loop;
  perform bridge_link('bom', b, 'BOM', p_bom->>'name');
  return jsonb_build_object('bom_id', b, 'active', active, 'missing_items', missing);
end $$;

-- Payload phiếu kho: thêm lệnh sản xuất ERPNext (cấp vật tư = Material Transfer for Manufacture)
create function bridge_stock_doc_wo(p_doc uuid) returns text
language sql stable security definer set search_path = public as $$
  select w.erp_name from stock_docs d join work_orders w on w.id = d.work_order_id
  where d.id = p_doc and (select true from (select bridge_guard()) g);
$$;

revoke all on function bridge_mfg_payload(text,uuid), bridge_bom_synced(uuid,text), bridge_apply_wo(jsonb), bridge_apply_job_cards(jsonb),
  bridge_mfg_posted(text,uuid,text,bigint), bridge_stock_doc_wo(uuid) from public, anon, authenticated;
revoke all on function engineering_guard(text), mfg_guard(text,text) from public, anon;
grant execute on function workstation_save(uuid,jsonb), routing_save(uuid,jsonb,jsonb), bom_save(uuid,jsonb,jsonb), bom_new_revision(uuid),
  bom_action(uuid,text,text), wo_save(uuid,jsonb), wo_action(uuid,text), wo_issue_draft(uuid), job_report(uuid,timestamptz,timestamptz,numeric,int,text),
  wo_complete(uuid,numeric), wo_shortage(uuid) to authenticated;
revoke all on function workstation_save(uuid,jsonb), routing_save(uuid,jsonb,jsonb), bom_save(uuid,jsonb,jsonb), bom_new_revision(uuid),
  bom_action(uuid,text,text), wo_save(uuid,jsonb), wo_action(uuid,text), wo_issue_draft(uuid), job_report(uuid,timestamptz,timestamptz,numeric,int,text),
  wo_complete(uuid,numeric), wo_shortage(uuid) from anon;

-- ============ Dữ liệu nền: 8 trạm + quy trình chuẩn theo bảng bấm giờ (factory-twin/data/process.json) ============
insert into workstations(code, name, capacity, bay, note) values
  ('CAT-LOC', 'Cắt CNC & lốc', 2, 'A', 'CNC plasma, CNC laser, máy lốc'),
  ('EP-VE',   'Đạp / vê chỏm', 2, 'B', 'Ép tô, máy vê'),
  ('LAM-CHAN','Làm chân bình', 2, 'B', null),
  ('GA-HAN',  'Gá / hàn tay', 3, 'B', 'Gá bích, chân, chỏm–thân'),
  ('HAN-TD',  'Hàn tự động chỏm–thân', 3, 'B', '3 máy hàn tự động'),
  ('PHU-KIEN','Phụ kiện (ống, bộ trộn)', 1, 'B', null),
  ('THU-AP',  'Vệ sinh & thử áp', 2, 'C', 'Đã gồm thời gian cẩu vào/ra'),
  ('SON',     'Sơn hoàn thiện', 2, 'C', null)
on conflict (code) do nothing;

do $$
declare r uuid; ws record; ops jsonb; x jsonb; n int;
  data jsonb := '[
   ["Bình foam 3000L nằm",[["Cắt lốc",3],["Đạp, vê chỏm",3],["Làm chân",4],["Gá chỏm thân",5],["Gá bích vào chỏm, thân",4.5],["Gá chân vào thân",2.5],["Phụ kiện",10],["Hàn tự động chỏm thân",6.5],["Vệ sinh thử áp",18],["Sơn hoàn thiện",5]]],
   ["Bình foam 3500L đứng",[["Cắt lốc",3],["Đạp, vê chỏm",3],["Làm chân",3.5],["Gá bích, chân, chỏm thân",14],["Phụ kiện",10],["Hàn tự động chỏm thân",7],["Vệ sinh thử áp",18],["Sơn hoàn thiện",5]]],
   ["Bình foam 2000L đứng",[["Cắt lốc",2.5],["Đạp, vê chỏm",2.5],["Làm chân",3],["Gá",7.5],["Gá",4],["Hàn tự động chỏm thân",7],["Phụ kiện",10],["Vệ sinh thử áp",14],["Sơn hoàn thiện",4]]],
   ["Bình foam 1000L đứng",[["Cắt lốc",3],["Đạp, vê chỏm",2],["Làm chân",3],["Gá",7],["Gá",2],["Hàn tự động chỏm thân",5],["Phụ kiện",10],["Vệ sinh thử áp",11],["Sơn hoàn thiện",4]]],
   ["Bình foam 4000L đứng",[["Cắt lốc",4],["Đạp, vê chỏm",3],["Làm chân",3],["Gá",9],["Gá",3],["Hàn tự động chỏm thân",6],["Phụ kiện",14],["Vệ sinh thử áp",13.5],["Sơn hoàn thiện",4.5]]],
   ["Bình khí nén 800L",[["Cắt lốc",1.5],["Đạp, vê chỏm",2],["Làm chân",2.5],["Gá",1],["Gá",3],["Hàn tự động chỏm thân",3],["Vệ sinh thử áp",6],["Sơn hoàn thiện",3]]],
   ["Bình khí nén 1500L",[["Cắt lốc",1.5],["Đạp, vê chỏm",2.5],["Làm chân",3],["Gá",1],["Gá",2.5],["Hàn tự động chỏm thân",4.5],["Vệ sinh thử áp",9],["Sơn hoàn thiện",4]]],
   ["Bình khí nén 2000L",[["Cắt lốc",2.5],["Đạp, vê chỏm",2.5],["Làm chân",3],["Gá",4],["Gá",7],["Hàn tự động chỏm thân",6],["Gá",6],["Vệ sinh thử áp",12],["Sơn hoàn thiện",4]]],
   ["Bình khí nén 5000L",[["Cắt lốc",4],["Hàn phôi chỏm, đạp, vê chỏm",6],["Làm chân",3],["Gá",1.5],["Gá",3],["Hàn tự động chỏm thân",6],["Gá",4],["Vệ sinh thử áp",18],["Sơn hoàn thiện",5]]],
   ["Bình khí nén 20000L",[["Cắt lốc",4.5],["Hàn phôi chỏm, đạp, vê chỏm",11],["Làm chân",4],["Hàn nối thân",9],["Gá",4.5],["Gá",10],["Hàn tự động chỏm thân",28.5],["Gá",8],["Vệ sinh thử áp",23.5],["Sơn hoàn thiện",4.5]]]
  ]';
  t jsonb;
begin
  for t in select value from jsonb_array_elements(data) loop
    if exists (select 1 from routings where name = 'Quy trình ' || (t->>0)) then continue; end if;
    insert into routings(name, note) values ('Quy trình ' || (t->>0), 'Giờ công chuẩn từ bảng bấm giờ 10/2026 — cần Quản đốc xác nhận') returning id into r;
    n := 0;
    for x in select value from jsonb_array_elements(t->1) loop
      n := n + 1;
      insert into routing_ops(routing_id, seq, name, workstation_id, hours)
      values (r, n, x->>0, (select id from workstations where code = case
          when x->>0 ilike 'Cắt%' then 'CAT-LOC' when x->>0 ilike '%vê chỏm%' then 'EP-VE' when x->>0 ilike 'Làm chân%' then 'LAM-CHAN'
          when x->>0 ilike 'Hàn tự động%' then 'HAN-TD' when x->>0 ilike 'Phụ kiện%' then 'PHU-KIEN' when x->>0 ilike '%thử áp%' then 'THU-AP'
          when x->>0 ilike 'Sơn%' then 'SON' else 'GA-HAN' end), (x->>1)::numeric);
    end loop;
  end loop;
end $$;

-- Đẩy quy trình mẫu sang ERPNext (trạm đã tự vào outbox qua trigger)
select erp_enqueue('routing', id) from routings;
