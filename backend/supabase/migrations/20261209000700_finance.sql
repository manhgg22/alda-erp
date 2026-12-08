-- HẠNG MỤC 7 — TÀI CHÍNH – KẾ TOÁN (thu theo đợt, hoá đơn bán/mua, thu chi, công nợ, lãi lỗ theo mã đơn)
--
--  * Sổ kế toán gốc là ERPNext (Sales Invoice, Purchase Invoice, Payment Entry). Repo chỉ giữ:
--      - kế hoạch thu theo đợt (fin_payment_schedule),
--      - "yêu cầu lập chứng từ" của kế toán (fin_invoices, fin_payments) → outbox → bridge,
--      - bản sao số liệu ERPNext (fin_erp_*) do bridge/src/finance.ts: mirrorFinance() chép về.
--    Công nợ, tuổi nợ, doanh thu LUÔN tính từ bản sao ERPNext (kể cả chứng từ lập thẳng trong ERPNext).
--  * Tiền chỉ người có finance:view + prices:view thấy. Kinh doanh (finance.ar_own) chỉ thấy phải thu
--    của khách do mình phụ trách — không thấy giá vốn, phải trả, lãi lỗ.
--  * Chạy lại được nhiều lần.

-- ============ Phân quyền ============
insert into role_permissions(role_id, module, action, allowed)
select 'accountant', 'finance', a, true from unnest(array['view','create','update','approve','export']) a
on conflict (role_id, module, action) do update set allowed = true;
-- Kế toán phải thấy giá/tiền để lập và đối chiếu hoá đơn (bản quan sát cũ để false)
insert into role_permissions(role_id, module, action, allowed) values ('accountant','prices','view',true)
on conflict (role_id, module, action) do update set allowed = true;
insert into role_permissions(role_id, module, action, allowed) values ('sales','finance.ar_own','view',true)
on conflict do nothing;

-- ============ Kế hoạch thu theo đợt ============
create table if not exists fin_payment_schedule (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id),
  customer_id uuid not null references partners(id),
  seq int not null,
  name text not null,
  percent numeric check (percent > 0 and percent <= 100),
  amount numeric not null check (amount > 0),                 -- số phải thu, ĐÃ gồm VAT
  vat_rate numeric not null default 10 check (vat_rate in (0,5,8,10)),
  milestone text check (milestone ~ '^T[0-9]$'),              -- mốc dự án T0–T9 làm đợt đến hạn
  due_days int not null default 0 check (due_days >= 0),      -- số ngày được nợ sau khi đạt mốc
  due_date date,                                              -- hạn cố định / chậm nhất (tuỳ chọn khi có mốc)
  condition text,
  source text not null default 'manual' check (source in ('manual','contract')),
  source_ref text,
  triggered_at date,                                          -- ngày mốc đạt
  notified_at timestamptz,
  note text,
  created_by uuid default auth.uid() references profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists fin_schedule_project_idx on fin_payment_schedule(project_id, seq);
-- Nối với điều khoản hợp đồng của phân hệ Bán hàng (contract_payment_terms): số tiền do hợp đồng/phụ lục quyết định
alter table fin_payment_schedule add column if not exists contract_term_id uuid;
do $$ begin
  if to_regclass('public.contract_payment_terms') is not null and not exists (select 1 from pg_constraint where conname = 'fin_schedule_cpt_fk') then
    alter table fin_payment_schedule add constraint fin_schedule_cpt_fk foreign key (contract_term_id) references contract_payment_terms(id) on delete set null;
  end if;
end $$;
create unique index if not exists fin_schedule_cpt_uq on fin_payment_schedule(contract_term_id) where contract_term_id is not null;

-- ============ Yêu cầu lập hoá đơn / thu chi ============
create table if not exists fin_invoices (
  id uuid primary key default gen_random_uuid(),
  code text unique,
  kind text not null check (kind in ('sales','purchase')),
  source text not null check (source in ('term','manual','sales_order','delivery_note','purchase_receipt')),
  source_ref text,                                            -- tên Sales Order / Delivery Note / Purchase Receipt ERPNext
  term_id uuid references fin_payment_schedule(id) on delete set null,
  party_id uuid references partners(id),
  project_id uuid references projects(id),
  posting_date date not null,
  due_date date not null,
  bill_no text,                                               -- số hoá đơn GTGT (NCC / MISA)
  bill_date date,
  amount numeric check (amount > 0),                          -- gồm VAT (hoá đơn theo đợt / nhập tay)
  vat_rate numeric check (vat_rate in (0,5,8,10)),
  note text,
  status text not null default 'posting' check (status in ('posting','submitted','failed','cancelling','cancelled')),
  erp_name text, erp_error text,
  created_by uuid default auth.uid() references profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Một phiếu nhận / phiếu giao chỉ có một yêu cầu hoá đơn đang sống; số hoá đơn NCC không trùng
create unique index if not exists fin_invoices_source_uq on fin_invoices(source, source_ref)
  where source in ('purchase_receipt','delivery_note') and status in ('posting','submitted','cancelling');
create unique index if not exists fin_invoices_bill_uq on fin_invoices(party_id, lower(bill_no))
  where kind = 'purchase' and status in ('posting','submitted','cancelling');

create table if not exists fin_invoice_lines (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references fin_invoices(id) on delete cascade,
  position int not null,
  product_id uuid references products(id),
  description text not null,
  unit text,
  qty numeric not null check (qty > 0),
  rate numeric not null check (rate >= 0),                    -- đơn giá CHƯA VAT
  vat_rate numeric not null default 10 check (vat_rate in (0,5,8,10))
);

create table if not exists fin_payments (
  id uuid primary key default gen_random_uuid(),
  code text unique,
  direction text not null check (direction in ('receive','pay')),
  party_id uuid not null references partners(id),
  project_id uuid references projects(id),
  term_id uuid references fin_payment_schedule(id) on delete set null,  -- đợt thu được ghi nhận (tạm ứng hoặc trả hoá đơn)
  amount numeric not null check (amount > 0),
  method text not null check (method in ('bank','cash')),
  paid_date date not null,
  reference_no text,
  note text,
  status text not null default 'posting' check (status in ('posting','posted','failed','cancelling','cancelled')),
  erp_name text, erp_error text,
  created_by uuid default auth.uid() references profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists fin_payment_allocations (
  payment_id uuid not null references fin_payments(id) on delete cascade,
  erp_invoice text not null,
  amount numeric not null check (amount > 0),
  primary key (payment_id, erp_invoice)
);

create or replace function fin_set_code() returns trigger language plpgsql as $$
begin
  if new.code is null then
    new.code := next_doc_no(case when tg_table_name = 'fin_invoices' then case when to_jsonb(new)->>'kind' = 'sales' then 'HDB' else 'HDM' end
                                 else case when to_jsonb(new)->>'direction' = 'receive' then 'PT' else 'PC' end end);
  end if;
  return new;
end $$;
drop trigger if exists trg_code on fin_invoices;
create trigger trg_code before insert on fin_invoices for each row execute function fin_set_code();
drop trigger if exists trg_code on fin_payments;
create trigger trg_code before insert on fin_payments for each row execute function fin_set_code();

-- ============ Bản sao ERPNext ============
create table if not exists fin_erp_invoices (
  erp_name text primary key,
  kind text not null check (kind in ('sales','purchase')),
  party_id uuid references partners(id),
  party_name text,
  project_id uuid references projects(id),
  posting_date date, due_date date,
  bill_no text,
  net_total numeric not null default 0,
  tax_total numeric not null default 0,
  grand_total numeric not null default 0,
  outstanding numeric not null default 0,
  docstatus int not null,
  erp_status text,
  is_return boolean not null default false,
  return_against text,
  invoice_id uuid references fin_invoices(id) on delete set null,
  erp_modified text,
  synced_at timestamptz not null default now()
);
create table if not exists fin_erp_invoice_lines (
  erp_name text not null references fin_erp_invoices(erp_name) on delete cascade,
  idx int not null,
  item_code text, item_name text,
  project_id uuid references projects(id),
  material_id uuid references materials(id),
  product_id uuid references products(id),
  qty numeric not null default 0,
  net_amount numeric not null default 0,
  primary key (erp_name, idx)
);
create index if not exists fin_erp_invoice_lines_project_idx on fin_erp_invoice_lines(project_id);
create table if not exists fin_erp_payments (
  erp_name text primary key,
  direction text not null check (direction in ('receive','pay')),
  party_id uuid references partners(id),
  party_name text,
  project_id uuid references projects(id),
  posting_date date,
  amount numeric not null default 0,
  unallocated numeric not null default 0,
  mode text, reference_no text,
  docstatus int not null,
  payment_id uuid references fin_payments(id) on delete set null,
  refs jsonb not null default '[]',
  erp_modified text,
  synced_at timestamptz not null default now()
);
create table if not exists fin_erp_billables (              -- PR / DN / SO còn chưa lập đủ hoá đơn
  erp_name text primary key,
  doctype text not null check (doctype in ('Purchase Receipt','Delivery Note','Sales Order')),
  party_id uuid references partners(id),
  party_name text,
  project_id uuid references projects(id),
  stock_doc_id uuid references stock_docs(id) on delete set null,
  posting_date date,
  net_total numeric not null default 0,
  grand_total numeric not null default 0,
  per_billed numeric not null default 0,
  erp_status text,
  docstatus int not null,
  is_return boolean not null default false,
  erp_modified text,
  synced_at timestamptz not null default now()
);

-- Đơn giá giờ công để tính giá thành. Giữ riêng (không đọc được bởi xưởng/QC);
-- chưa đặt thì lấy workstations.hour_rate.
create table if not exists fin_hour_rates (
  workstation_id uuid primary key references workstations(id) on delete cascade,
  rate numeric not null check (rate >= 0),
  updated_by uuid default auth.uid() references profiles(id),
  updated_at timestamptz not null default now()
);

-- ============ Quyền đọc ============
create or replace function fin_can_view() returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and has_perm('finance','view') and has_perm('prices','view');
$$;
create or replace function fin_guard(p_action text) returns void language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not has_perm('finance', p_action) or not has_perm('prices','view') then
    raise exception 'Không có quyền Tài chính (%)', p_action;
  end if;
end $$;
-- Kinh doanh xem phải thu khách của mình: cần thêm quyền xem giá bán (sales.prices — phân hệ Bán hàng)
create or replace function fin_can_view_own() returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and has_perm('finance.ar_own','view') and has_perm('sales.prices','view');
$$;
-- Khách "của mình": chủ đối tác, phụ trách dự án / hợp đồng, hoặc người lập đơn hàng
create or replace function fin_is_own(p_party uuid, p_project uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from partners where id = p_party and owner_id = auth.uid())
      or exists (select 1 from projects p left join sales_orders s on s.id = p.sales_order_id
                  where p.id = p_project and (p.owner_id = auth.uid() or s.created_by = auth.uid()
                     or exists (select 1 from sales_contracts c where c.id = coalesce(to_jsonb(p)->>'contract_id', s.contract_id::text)::uuid
                                  and (to_jsonb(c)->>'owner_id' = auth.uid()::text or c.created_by = auth.uid()))));
$$;

do $$
declare t text;
begin
  foreach t in array array['fin_payment_schedule','fin_invoices','fin_invoice_lines','fin_payments','fin_payment_allocations',
                           'fin_erp_invoices','fin_erp_invoice_lines','fin_erp_payments','fin_erp_billables','fin_hour_rates'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on %I from public, anon, authenticated', t);
    execute format('grant select on %I to authenticated', t);
    execute format('drop policy if exists fin_read on %I', t);
    execute format('create policy fin_read on %I for select to authenticated using (fin_can_view())', t);
  end loop;
end $$;

-- ============ Mốc dự án → đợt đến hạn ============
create or replace function fin_today() returns date language sql stable as $$ select (now() at time zone 'Asia/Ho_Chi_Minh')::date $$;

create or replace function fin_notify_accountants(p_title text, p_body text, p_link text) returns void
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform notify(p.id, p_title, p_body, p_link) from profiles p
   where p.active and (p.role_id = 'accountant' or exists (select 1 from role_permissions r
          where r.role_id = p.role_id and r.module = 'finance' and r.action = 'create' and r.allowed));
  get diagnostics n = row_count;
  if n = 0 then perform notify(p.id, p_title, p_body, p_link) from profiles p where p.active and p.role_id = 'admin'; end if;
end $$;

-- Số đã thu của một đợt (theo ERPNext) = mọi phiếu thu ghi cho đợt (kể cả tạm ứng sau này cấn vào hoá đơn khác)
--   + phần đã trả trên hoá đơn của đợt bằng phiếu KHÔNG ghi đợt (vd lập thẳng trong ERPNext)
create or replace function fin_term_collected(p_term uuid) returns numeric language sql stable security definer set search_path = public as $$
  select coalesce((select sum(e.amount) from fin_erp_payments e join fin_payments p on p.id = e.payment_id
                    where p.term_id = p_term and e.docstatus = 1), 0)
       + coalesce((select sum(greatest(0, m.grand_total - m.outstanding
                          - coalesce((select -sum(c.grand_total) from fin_erp_invoices c where c.return_against = m.erp_name and c.docstatus = 1), 0)
                          - coalesce((select sum((r->>'amount')::numeric) from fin_erp_payments e
                                        join fin_payments p on p.id = e.payment_id and p.term_id is not null
                                        cross join jsonb_array_elements(e.refs) r
                                       where e.docstatus = 1 and r->>'erp_invoice' = m.erp_name), 0)))
                     from fin_erp_invoices m join fin_invoices i on i.id = m.invoice_id
                    where i.term_id = p_term and m.docstatus = 1 and not m.is_return), 0);
$$;
-- Tiền đã nhập trên web nhưng ERPNext chưa xác nhận
create or replace function fin_term_pending(p_term uuid) returns numeric language sql stable security definer set search_path = public as $$
  select coalesce((select sum(p.amount) from fin_payments p where p.term_id = p_term and p.status = 'posting'), 0)
       + coalesce((select sum(a.amount) from fin_payment_allocations a
                     join fin_payments p on p.id = a.payment_id and p.status = 'posting' and p.term_id is null
                     join fin_erp_invoices m on m.erp_name = a.erp_invoice
                     join fin_invoices i on i.id = m.invoice_id where i.term_id = p_term), 0);
$$;
create or replace function fin_term_billed(p_term uuid) returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(coalesce(m.grand_total, i.amount)), 0)
    from fin_invoices i left join fin_erp_invoices m on m.erp_name = i.erp_name
   where i.term_id = p_term and i.status in ('posting','submitted','cancelling');
$$;

-- Nhắc kế toán: đợt vừa đạt mốc hoặc đến hạn (mỗi đợt một lần)
create or replace function fin_notify_due(p_project uuid default null) returns int
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  for r in select s.*, p.code as project_code, c.name as customer_name
             from fin_payment_schedule s join projects p on p.id = s.project_id join partners c on c.id = s.customer_id
            where s.notified_at is null and (p_project is null or s.project_id = p_project)
              and (s.triggered_at is not null or s.due_date <= fin_today())
              and fin_term_collected(s.id) < s.amount - 0.5
            for update of s skip locked loop
    perform fin_notify_accountants('Đến đợt thu: ' || r.project_code || ' · ' || r.name,
      r.customer_name || ' · ' || to_char(r.amount, 'FM999,999,999,999') || ' ₫'
        || case when r.triggered_at is not null then ' · đã đạt mốc ' || r.milestone else ' · hạn ' || to_char(r.due_date, 'DD/MM/YYYY') end,
      '/finance/schedule?project=' || r.project_id);
    update fin_payment_schedule set notified_at = now() where id = r.id;
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function fin_apply_milestones(p_project uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r record; reached date;
begin
  for r in select * from fin_payment_schedule where project_id = p_project loop
    reached := null;
    if r.milestone is not null then
      select max(coalesce(st.actual_end, fin_today())) into reached from project_steps st
       where st.project_id = p_project and substring(st.name from '^T[0-9]') = r.milestone and (st.actual_end is not null or st.progress >= 100);
    end if;
    if r.contract_term_id is not null and to_regclass('public.contract_payment_terms') is not null then
      reached := coalesce((select (t.triggered_at at time zone 'Asia/Ho_Chi_Minh')::date from contract_payment_terms t where t.id = r.contract_term_id), reached);
    end if;
    if reached is distinct from r.triggered_at then
      update fin_payment_schedule set triggered_at = reached, updated_at = now(),
             notified_at = case when reached is null then null else notified_at end where id = r.id;
    end if;
  end loop;
  perform fin_notify_due(p_project);
end $$;

create or replace function fin_step_changed() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from fin_payment_schedule where project_id = new.project_id and milestone = substring(new.name from '^T[0-9]')) then
    perform fin_apply_milestones(new.project_id);
    perform fin_push_contract_terms(new.project_id);
  end if;
  return new;
end $$;
drop trigger if exists fin_step_changed on project_steps;
create trigger fin_step_changed after insert or update of progress, actual_end, name on project_steps
  for each row execute function fin_step_changed();

-- Tài chính ghi ngược số đã xuất hoá đơn / đã thu vào điều khoản hợp đồng (cột dành cho Tài chính)
create or replace function fin_push_contract_terms(p_project uuid default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if to_regclass('public.contract_payment_terms') is null then return; end if;
  update contract_payment_terms t set invoiced_amount = x.billed, paid_amount = x.collected, status = x.status, updated_at = now()
    from (select s.contract_term_id as id, y.billed, y.collected,
            case when y.collected >= s.amount - 0.5 then 'paid'
                 when y.billed >= s.amount - 0.5 then 'invoiced'
                 when s.triggered_at is not null or s.due_date <= fin_today() then 'due' else 'pending' end as status
          from fin_payment_schedule s
          cross join lateral (select round(fin_term_billed(s.id)) as billed, round(fin_term_collected(s.id)) as collected) y
          where s.contract_term_id is not null and (p_project is null or s.project_id = p_project)) x
   where t.id = x.id and t.status <> 'cancelled'
     and (t.invoiced_amount, t.paid_amount, t.status) is distinct from (x.billed, x.collected, x.status);
end $$;

-- Hợp đồng hiệu lực → kế hoạch thu của dự án chính. Không ghi đè kế hoạch kế toán đã nhập tay.
create or replace function fin_sync_contract(p_contract uuid) returns int
language plpgsql security definer set search_path = public as $$
declare c sales_contracts; j jsonb; proj uuid; cust uuid; t record; vat numeric; ms text; n int := 0;
begin
  if to_regclass('public.contract_payment_terms') is null then return 0; end if;
  select * into c from sales_contracts where id = p_contract;
  if not found or c.status not in ('active','expired','closed') then return 0; end if;
  j := to_jsonb(c);
  proj := coalesce((j->>'project_id')::uuid,
                   (select p.id from projects p where to_jsonb(p)->>'contract_id' = c.id::text order by p.code limit 1),
                   (select p.id from projects p join sales_orders s on s.id = p.sales_order_id where s.contract_id = c.id order by p.code limit 1));
  select coalesce(customer_id, c.customer_id) into cust from projects where id = proj;
  if proj is null or cust is null then return 0; end if;
  if exists (select 1 from fin_payment_schedule where project_id = proj and contract_term_id is null) then return 0; end if;
  vat := round(100 * (j->>'vat_total')::numeric / nullif((j->>'subtotal')::numeric, 0));
  if vat is null or vat not in (0,5,8,10) then vat := 10; end if;
  for t in select * from contract_payment_terms where contract_id = p_contract and status <> 'cancelled' and amount > 0 order by seq loop
    ms := case t.trigger_event when 'contract_signed' then 'T2' when 'before_delivery' then 'T8' when 'delivered' then 'T9' end;
    insert into fin_payment_schedule(project_id, customer_id, seq, name, percent, amount, vat_rate, milestone, due_days, due_date, condition, source, source_ref, contract_term_id)
    values (proj, cust, t.seq, t.name, nullif(t.percent, 0), t.amount, vat, ms, greatest(0, t.due_days), t.due_date, t.trigger_note, 'contract', t.id::text, t.id)
    on conflict (contract_term_id) where contract_term_id is not null do update set seq = excluded.seq, name = excluded.name, percent = excluded.percent,
      amount = excluded.amount, due_days = excluded.due_days, due_date = coalesce(excluded.due_date, fin_payment_schedule.due_date),
      condition = coalesce(excluded.condition, fin_payment_schedule.condition), updated_at = now();
    n := n + 1;
  end loop;
  -- đợt bị phụ lục bỏ đi và chưa phát sinh chứng từ
  delete from fin_payment_schedule s where s.project_id = proj and s.source = 'contract'
    and (s.contract_term_id is null or exists (select 1 from contract_payment_terms ct where ct.id = s.contract_term_id and ct.status = 'cancelled'))
    and not exists (select 1 from fin_invoices i where i.term_id = s.id) and not exists (select 1 from fin_payments f where f.term_id = s.id);
  perform fin_apply_milestones(proj);
  return n;
end $$;

-- Trigger trên bảng của Bán hàng: lỗi phía Tài chính chỉ cảnh báo, không chặn nghiệp vụ bán hàng
create or replace function fin_contract_changed() returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    perform fin_sync_contract(case when tg_table_name = 'sales_contracts' then (to_jsonb(new)->>'id')::uuid
                                   else (to_jsonb(case when tg_op = 'DELETE' then old else new end)->>'contract_id')::uuid end);
  exception when others then raise warning 'fin_sync_contract: %', sqlerrm;
  end;
  return null;
end $$;
drop trigger if exists fin_contract_changed on sales_contracts;
create constraint trigger fin_contract_changed after update on sales_contracts
  deferrable initially deferred for each row execute function fin_contract_changed();
do $$ begin
  if to_regclass('public.contract_payment_terms') is null then return; end if;
  drop trigger if exists fin_contract_changed on contract_payment_terms;
  create trigger fin_contract_changed after insert or delete on contract_payment_terms for each row execute function fin_contract_changed();
  drop trigger if exists fin_contract_changed_upd on contract_payment_terms;
  create trigger fin_contract_changed_upd after update on contract_payment_terms for each row
    when ((old.seq, old.name, old.percent, old.amount, old.due_days, old.due_date, old.triggered_at, old.trigger_event, old.status = 'cancelled')
          is distinct from (new.seq, new.name, new.percent, new.amount, new.due_days, new.due_date, new.triggered_at, new.trigger_event, new.status = 'cancelled'))
    execute function fin_contract_changed();
end $$;

create or replace function fin_check_due() returns int language plpgsql security definer set search_path = public as $$
begin
  perform fin_guard('view');
  perform fin_push_contract_terms(null);
  return fin_notify_due(null);
end $$;

-- ============ Danh sách đợt thu ============
create or replace function fin_schedule(p_project uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare full_view boolean := fin_can_view();
begin
  if auth.uid() is null or not (full_view or fin_can_view_own()) then raise exception 'Không có quyền xem công nợ'; end if;
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.effective_due nulls last, x.project_code, x.seq) from (
    select y.*,
      greatest(0, y.amount - y.collected) as remaining,
      case when y.collected >= y.amount - 0.5 then 'paid'
           when y.effective_due < fin_today() then 'overdue'
           when y.effective_due <= fin_today() or y.reached is not null then 'due'
           else 'waiting' end as state,
      case when y.collected < y.amount - 0.5 and y.effective_due < fin_today() then fin_today() - y.effective_due else 0 end as days_overdue
    from (
      select s.id, s.project_id, p.code as project_code, p.name as project_name, s.customer_id, c.name as customer_name,
        s.seq, s.name, s.percent, s.amount, s.vat_rate, s.milestone, s.due_days, s.due_date, s.condition, s.source, s.note,
        s.triggered_at as reached,
        (select st.name from project_steps st where st.project_id = s.project_id and substring(st.name from '^T[0-9]') = s.milestone limit 1) as milestone_name,
        least(s.due_date, s.triggered_at + s.due_days) as effective_due,
        fin_term_billed(s.id) as billed, fin_term_collected(s.id) as collected, fin_term_pending(s.id) as pending,
        coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'code', i.code, 'erp_name', i.erp_name, 'status', i.status, 'error', i.erp_error,
                    'amount', coalesce(m.grand_total, i.amount), 'outstanding', m.outstanding) order by i.created_at)
                    from fin_invoices i left join fin_erp_invoices m on m.erp_name = i.erp_name
                   where i.term_id = s.id and i.status <> 'cancelled'), '[]') as invoices,
        coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'code', f.code, 'erp_name', f.erp_name, 'status', f.status, 'error', f.erp_error,
                    'amount', f.amount) order by f.created_at) from fin_payments f where f.term_id = s.id and f.status <> 'cancelled'), '[]') as advances
      from fin_payment_schedule s join projects p on p.id = s.project_id join partners c on c.id = s.customer_id
      where (p_project is null or s.project_id = p_project) and (full_view or fin_is_own(s.customer_id, s.project_id))
    ) y) x), '[]');
end $$;

-- ============ Lưu kế hoạch thu ============
create or replace function fin_plan_save(p_project uuid, p_terms jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare prj projects; x jsonb; n int := 0; tid uuid; ids uuid[] := '{}'; cur fin_payment_schedule; amt numeric; used numeric; cust uuid; pct numeric := 0;
begin
  perform fin_guard(case when exists (select 1 from fin_payment_schedule where project_id = p_project) then 'update' else 'create' end);
  select * into prj from projects where id = p_project for update;
  if not found then raise exception 'Không thấy mã đơn'; end if;
  cust := prj.customer_id;
  if cust is null then raise exception 'Mã đơn % chưa gắn khách hàng', prj.code; end if;
  if jsonb_typeof(p_terms) is distinct from 'array' then raise exception 'Kế hoạch thu không hợp lệ'; end if;
  for x in select value from jsonb_array_elements(p_terms) loop
    n := n + 1;
    tid := nullif(x->>'id','')::uuid;
    amt := (x->>'amount')::numeric;
    if nullif(btrim(x->>'name'),'') is null then raise exception 'Đợt %: chưa có tên đợt', n; end if;
    if coalesce(amt, 0) <= 0 then raise exception 'Đợt %: số tiền phải lớn hơn 0', n; end if;
    if nullif(x->>'milestone','') is null and nullif(x->>'due_date','') is null
       and not exists (select 1 from fin_payment_schedule where id = tid and contract_term_id is not null) then
      raise exception 'Đợt %: chọn mốc dự án (T0–T9) hoặc nhập hạn thu', n;
    end if;
    pct := pct + coalesce(nullif(x->>'percent','')::numeric, 0);
    if tid is not null then
      select * into cur from fin_payment_schedule where id = tid and project_id = p_project for update;
      if not found then raise exception 'Đợt % không thuộc mã đơn này', n; end if;
      if cur.contract_term_id is not null and (amt <> cur.amount or btrim(x->>'name') <> cur.name) then
        raise exception 'Đợt "%" lấy từ hợp đồng — đổi tên/số tiền bằng phụ lục hợp đồng', cur.name;
      end if;
      used := greatest(fin_term_billed(tid), fin_term_collected(tid) + fin_term_pending(tid));
      if amt < used - 0.5 then raise exception 'Đợt "%": số tiền không được thấp hơn % đã lập hoá đơn / đã thu', cur.name, to_char(used, 'FM999,999,999,999'); end if;
      update fin_payment_schedule set seq = n, name = btrim(x->>'name'), percent = nullif(x->>'percent','')::numeric, amount = amt,
        vat_rate = coalesce(nullif(x->>'vat_rate','')::numeric, vat_rate), milestone = nullif(x->>'milestone',''),
        due_days = coalesce(nullif(x->>'due_days','')::int, 0), due_date = nullif(x->>'due_date','')::date,
        condition = nullif(x->>'condition',''), note = nullif(x->>'note',''), updated_at = now(),
        triggered_at = case when milestone is distinct from nullif(x->>'milestone','') then null else triggered_at end,
        notified_at = case when milestone is distinct from nullif(x->>'milestone','') or due_date is distinct from nullif(x->>'due_date','')::date then null else notified_at end
      where id = tid;
    else
      insert into fin_payment_schedule(project_id, customer_id, seq, name, percent, amount, vat_rate, milestone, due_days, due_date, condition, source, source_ref, note)
      values (p_project, cust, n, btrim(x->>'name'), nullif(x->>'percent','')::numeric, amt, coalesce(nullif(x->>'vat_rate','')::numeric, 10),
        nullif(x->>'milestone',''), coalesce(nullif(x->>'due_days','')::int, 0), nullif(x->>'due_date','')::date, nullif(x->>'condition',''),
        'manual', null, nullif(x->>'note',''))
      returning id into tid;
    end if;
    ids := ids || tid;
  end loop;
  if pct > 100.001 then raise exception 'Tổng tỷ lệ các đợt vượt 100%% (%)', pct; end if;
  if exists (select 1 from fin_payment_schedule s where s.project_id = p_project and not (s.id = any(ids))
              and (exists (select 1 from fin_invoices i where i.term_id = s.id and i.status <> 'cancelled' and i.status <> 'failed')
                or exists (select 1 from fin_payments f where f.term_id = s.id and f.status <> 'cancelled' and f.status <> 'failed'))) then
    raise exception 'Không xoá được đợt đã có hoá đơn hoặc đã thu tiền';
  end if;
  if exists (select 1 from fin_payment_schedule where project_id = p_project and contract_term_id is not null and not (id = any(ids))) then
    raise exception 'Không xoá được đợt lấy từ hợp đồng — bỏ đợt bằng phụ lục hợp đồng';
  end if;
  delete from fin_payment_schedule where project_id = p_project and not (id = any(ids));
  perform fin_apply_milestones(p_project);
  perform fin_push_contract_terms(p_project);
  return fin_schedule(p_project);
end $$;

-- Kế toán bấm "Lấy từ hợp đồng". p_replace: bỏ kế hoạch nhập tay (chưa phát sinh chứng từ) để dùng điều khoản hợp đồng.
drop function if exists fin_contract_terms(uuid);
create or replace function fin_import_contract(p_project uuid, p_replace boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare cid uuid; n int;
begin
  perform fin_guard('create');
  if to_regclass('public.contract_payment_terms') is null then raise exception 'Chưa có phân hệ hợp đồng — nhập tay các đợt thu'; end if;
  select coalesce((to_jsonb(p)->>'contract_id')::uuid, s.contract_id,
                  (select c.id from sales_contracts c where to_jsonb(c)->>'project_id' = p.id::text order by c.created_at desc limit 1))
    into cid from projects p left join sales_orders s on s.id = p.sales_order_id where p.id = p_project;
  if cid is null then raise exception 'Mã đơn này chưa gắn hợp đồng — nhập tay các đợt thu'; end if;
  if exists (select 1 from fin_payment_schedule where project_id = p_project and contract_term_id is null) then
    if not p_replace then raise exception 'Mã đơn đã có kế hoạch nhập tay — chọn "thay bằng điều khoản hợp đồng" nếu muốn bỏ'; end if;
    if exists (select 1 from fin_payment_schedule s where s.project_id = p_project and s.contract_term_id is null
                and (exists (select 1 from fin_invoices i where i.term_id = s.id and i.status not in ('cancelled','failed'))
                  or exists (select 1 from fin_payments f where f.term_id = s.id and f.status not in ('cancelled','failed')))) then
      raise exception 'Kế hoạch nhập tay đã có hoá đơn / phiếu thu — không thay được';
    end if;
    delete from fin_payment_schedule where project_id = p_project and contract_term_id is null;
  end if;
  n := fin_sync_contract(cid);
  if n = 0 then raise exception 'Hợp đồng chưa được duyệt, chưa có đợt thanh toán, hoặc dự án chính của hợp đồng là mã đơn khác'; end if;
  perform fin_push_contract_terms(p_project);
  return fin_schedule(p_project);
end $$;

-- ============ Lập hoá đơn ============
create or replace function fin_invoice_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  src text := p->>'source'; k text; t fin_payment_schedule; b fin_erp_billables; x jsonb; n int := 0;
  id_ uuid := gen_random_uuid(); party uuid := nullif(p->>'party_id','')::uuid; proj uuid := nullif(p->>'project_id','')::uuid;
  pdate date := coalesce(nullif(p->>'posting_date','')::date, fin_today()); ddate date := nullif(p->>'due_date','')::date;
  amt numeric; vat numeric; bno text := nullif(btrim(p->>'bill_no'),''); bdate date := nullif(p->>'bill_date','')::date;
  dup boolean := coalesce((p->>'allow_duplicate')::boolean, false); dest_ref text := nullif(p->>'source_ref','');
begin
  perform fin_guard('create');
  if src is null or src not in ('term','manual','sales_order','delivery_note','purchase_receipt') then raise exception 'Nguồn hoá đơn không hợp lệ'; end if;
  k := case when src = 'purchase_receipt' then 'purchase' else 'sales' end;
  if pdate > fin_today() then raise exception 'Ngày hạch toán không được sau hôm nay'; end if;
  if dup then perform fin_guard('approve'); end if;

  if src = 'term' then
    select * into t from fin_payment_schedule where id = nullif(p->>'term_id','')::uuid for update;
    if not found then raise exception 'Không thấy đợt thu'; end if;
    party := t.customer_id; proj := t.project_id; vat := t.vat_rate;
    amt := coalesce(nullif(p->>'amount','')::numeric, t.amount - fin_term_billed(t.id));
    if coalesce(amt, 0) <= 0 then raise exception 'Đợt "%" đã lập đủ hoá đơn', t.name; end if;
    if fin_term_billed(t.id) + amt > t.amount + 0.5 then
      raise exception 'Hoá đơn vượt số tiền của đợt "%" (đợt %, đã lập %)', t.name, to_char(t.amount,'FM999,999,999,999'), to_char(fin_term_billed(t.id),'FM999,999,999,999');
    end if;
  elsif src = 'manual' then
    if party is null then raise exception 'Chọn khách hàng'; end if;
    if jsonb_array_length(coalesce(p->'lines','[]')) = 0 then raise exception 'Hoá đơn chưa có dòng hàng'; end if;
    select sum(round((l->>'qty')::numeric * (l->>'rate')::numeric * (1 + coalesce((l->>'vat_rate')::numeric, 10) / 100)))
      into amt from jsonb_array_elements(p->'lines') l;
    if coalesce(amt, 0) <= 0 then raise exception 'Tổng tiền hoá đơn phải lớn hơn 0'; end if;
  else
    select * into b from fin_erp_billables where erp_name = dest_ref for update;
    if not found or b.docstatus <> 1 or b.is_return or b.per_billed >= 99.99
       or b.doctype <> (case src when 'sales_order' then 'Sales Order' when 'delivery_note' then 'Delivery Note' else 'Purchase Receipt' end) then
      raise exception 'Chứng từ % không còn chờ lập hoá đơn', dest_ref;
    end if;
    if exists (select 1 from fin_invoices where source = src and source_ref = dest_ref and status in ('posting','cancelling')) then
      raise exception 'Chứng từ % đang có một hoá đơn chờ ERPNext xác nhận', dest_ref;
    end if;
    party := b.party_id; proj := b.project_id;
    if party is null then raise exception 'Đối tác "%" của % chưa có trong danh mục web', b.party_name, dest_ref; end if;
  end if;

  -- Không ghi doanh thu hai lần: một mã đơn hoặc xuất theo đợt, hoặc theo đơn bán / phiếu giao
  if k = 'sales' and proj is not null and not dup and src <> 'manual' and exists (
       select 1 from fin_invoices i where i.project_id = proj and i.kind = 'sales' and i.status in ('posting','submitted')
         and (case when src = 'term' then i.source in ('sales_order','delivery_note') else i.source = 'term' end)) then
    raise exception 'Mã đơn này đã lập hoá đơn %. Lập thêm sẽ ghi doanh thu hai lần (cần người có quyền duyệt xác nhận)',
      case when src = 'term' then 'theo đơn bán / phiếu giao' else 'theo đợt thu' end;
  end if;

  if k = 'purchase' then
    if bno is null or bdate is null then raise exception 'Nhập số hoá đơn và ngày hoá đơn của nhà cung cấp'; end if;
    if bdate > pdate then raise exception 'Ngày hoá đơn NCC không được sau ngày hạch toán'; end if;
    if exists (select 1 from fin_invoices where kind = 'purchase' and party_id = party and lower(bill_no) = lower(bno) and status in ('posting','submitted','cancelling'))
       or exists (select 1 from fin_erp_invoices where kind = 'purchase' and party_id = party and lower(bill_no) = lower(bno) and docstatus = 1) then
      raise exception 'Số hoá đơn % của nhà cung cấp này đã được nhập', bno;
    end if;
  end if;
  ddate := greatest(coalesce(ddate, case when src = 'term' then least(t.due_date, t.triggered_at + t.due_days) end, pdate), pdate);

  insert into fin_invoices(id, kind, source, source_ref, term_id, party_id, project_id, posting_date, due_date, bill_no, bill_date, amount, vat_rate, note)
  values (id_, k, src, case when src in ('term','manual') then null else dest_ref end, t.id, party, proj, pdate, ddate, bno, bdate, amt, vat, nullif(p->>'note',''));
  if src = 'manual' then
    for x in select value from jsonb_array_elements(p->'lines') loop
      n := n + 1;
      if nullif(btrim(x->>'description'),'') is null then raise exception 'Dòng %: chưa có diễn giải', n; end if;
      insert into fin_invoice_lines(invoice_id, position, product_id, description, unit, qty, rate, vat_rate)
      values (id_, n, nullif(x->>'product_id','')::uuid, btrim(x->>'description'), nullif(x->>'unit',''), (x->>'qty')::numeric, (x->>'rate')::numeric,
              coalesce((x->>'vat_rate')::numeric, 10));
    end loop;
  end if;
  perform erp_enqueue('fin_invoice', id_);
  return (select to_jsonb(i) from fin_invoices i where id = id_);
end $$;

create or replace function fin_invoice_action(p_id uuid, p_action text) returns void
language plpgsql security definer set search_path = public as $$
declare i fin_invoices;
begin
  perform fin_guard(case when p_action = 'cancel' then 'approve' else 'create' end);
  select * into i from fin_invoices where id = p_id for update;
  if not found then raise exception 'Không thấy hoá đơn'; end if;
  if p_action = 'retry' and i.status = 'failed' then
    update fin_invoices set status = 'posting', erp_error = null, updated_at = now() where id = p_id;
  elsif p_action = 'discard' and i.status = 'failed' then
    update fin_invoices set status = 'cancelled', updated_at = now() where id = p_id; return;
  elsif p_action = 'cancel' and i.status = 'submitted' then
    if exists (select 1 from fin_payment_allocations a join fin_payments f on f.id = a.payment_id
                where a.erp_invoice = i.erp_name and f.status in ('posting','posted')) then
      raise exception 'Hoá đơn đã có phiếu thu/chi — huỷ phiếu thu/chi trước';
    end if;
    update fin_invoices set status = 'cancelling', erp_error = null, updated_at = now() where id = p_id;
  else raise exception 'Không thực hiện được thao tác này ở trạng thái hiện tại';
  end if;
  perform erp_enqueue('fin_invoice', p_id);
end $$;

-- ============ Thu / chi ============
create or replace function fin_payment_create(p jsonb, p_allocations jsonb default '[]') returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  dir text := p->>'direction'; party uuid := nullif(p->>'party_id','')::uuid; proj uuid := nullif(p->>'project_id','')::uuid;
  amt numeric := nullif(p->>'amount','')::numeric; meth text := coalesce(nullif(p->>'method',''), 'bank');
  pdate date := coalesce(nullif(p->>'paid_date','')::date, fin_today()); ref text := nullif(btrim(p->>'reference_no'),'');
  allocs jsonb := coalesce(p_allocations, '[]'); id_ uuid := gen_random_uuid(); t fin_payment_schedule; m fin_erp_invoices; x jsonb; a numeric;
  total numeric := 0; avail numeric; term uuid := nullif(p->>'term_id','')::uuid; tid uuid; inv_terms uuid[] := '{}'; projects_ uuid[] := '{}';
  seen text[] := '{}'; add_ numeric;
begin
  perform fin_guard('create');
  if dir is null or dir not in ('receive','pay') then raise exception 'Loại phiếu không hợp lệ'; end if;
  if coalesce(amt, 0) <= 0 then raise exception 'Số tiền phải lớn hơn 0'; end if;
  if pdate > fin_today() then raise exception 'Ngày thu/chi không được sau hôm nay'; end if;
  if meth = 'bank' and ref is null then raise exception 'Chuyển khoản phải ghi số giao dịch / số UNC'; end if;
  if term is not null then
    if dir <> 'receive' then raise exception 'Đợt thu chỉ dùng cho phiếu thu'; end if;
    select * into t from fin_payment_schedule where id = term for update;
    if not found then raise exception 'Không thấy đợt thu'; end if;
    if party is not null and party <> t.customer_id then raise exception 'Đợt thu của khách hàng khác'; end if;
    party := t.customer_id; proj := t.project_id;
  end if;
  for x in select value from jsonb_array_elements(allocs) loop
    a := (x->>'amount')::numeric;
    if x->>'erp_invoice' = any(seen) then raise exception 'Hoá đơn % bị chọn hai lần', x->>'erp_invoice'; end if;
    seen := seen || (x->>'erp_invoice');
    select * into m from fin_erp_invoices where erp_name = x->>'erp_invoice' for update;
    if not found or m.docstatus <> 1 or m.is_return or m.kind <> (case dir when 'receive' then 'sales' else 'purchase' end) then
      raise exception 'Hoá đơn % không hợp lệ cho phiếu này', x->>'erp_invoice';
    end if;
    if party is null then party := m.party_id; end if;
    if m.party_id is distinct from party then raise exception 'Hoá đơn % của đối tác khác', m.erp_name; end if;
    avail := m.outstanding - coalesce((select sum(al.amount) from fin_payment_allocations al join fin_payments f on f.id = al.payment_id
                                        where al.erp_invoice = m.erp_name and f.status = 'posting'), 0);
    if coalesce(a, 0) <= 0 or a > avail + 0.5 then
      raise exception 'Số phân bổ vượt số còn nợ của hoá đơn % (còn %)', m.erp_name, to_char(greatest(0, avail), 'FM999,999,999,999');
    end if;
    inv_terms := inv_terms || (select term_id from fin_invoices where id = m.invoice_id);
    projects_ := projects_ || m.project_id;
    total := total + a;
  end loop;
  if jsonb_array_length(allocs) > 0 then
    if abs(total - amt) > 0.5 then raise exception 'Tổng phân bổ (%) phải bằng số tiền phiếu (%)', to_char(total,'FM999,999,999,999'), to_char(amt,'FM999,999,999,999'); end if;
    if proj is null and (select count(distinct v) from unnest(projects_) v) = 1 then proj := projects_[1]; end if;
    if term is not null and exists (select 1 from unnest(inv_terms) v where v is not null and v <> term) then
      raise exception 'Hoá đơn được chọn thuộc đợt thu khác';
    end if;
    -- trả hoá đơn của đúng một đợt → ghi nhận cho đợt đó
    if term is null and dir = 'receive' and (select count(distinct v) from unnest(inv_terms) v) = 1 and array_position(inv_terms, null) is null then
      term := inv_terms[1];
    end if;
  end if;
  if party is null then raise exception 'Chọn đối tác'; end if;
  -- Không thu vượt số tiền của đợt
  for tid in select distinct v from unnest(inv_terms || term) v where v is not null loop
    select * into t from fin_payment_schedule where id = tid for update;
    add_ := case when tid = term then amt else
      (select coalesce(sum((y->>'amount')::numeric), 0) from jsonb_array_elements(allocs) y
         join fin_erp_invoices e on e.erp_name = y->>'erp_invoice' join fin_invoices i on i.id = e.invoice_id where i.term_id = tid) end;
    if fin_term_collected(tid) + fin_term_pending(tid) + add_ > t.amount + 0.5 then
      raise exception 'Thu vượt số tiền của đợt "%": còn được thu %', t.name,
        to_char(greatest(0, t.amount - fin_term_collected(tid) - fin_term_pending(tid)), 'FM999,999,999,999');
    end if;
  end loop;
  insert into fin_payments(id, direction, party_id, project_id, term_id, amount, method, paid_date, reference_no, note)
  values (id_, dir, party, proj, term, amt, meth, pdate, ref, nullif(p->>'note',''));
  insert into fin_payment_allocations(payment_id, erp_invoice, amount)
  select id_, y->>'erp_invoice', (y->>'amount')::numeric from jsonb_array_elements(allocs) y;
  perform erp_enqueue('fin_payment', id_);
  return (select to_jsonb(f) from fin_payments f where id = id_);
end $$;

create or replace function fin_payment_action(p_id uuid, p_action text) returns void
language plpgsql security definer set search_path = public as $$
declare f fin_payments;
begin
  perform fin_guard(case when p_action = 'cancel' then 'approve' else 'create' end);
  select * into f from fin_payments where id = p_id for update;
  if not found then raise exception 'Không thấy phiếu thu/chi'; end if;
  if p_action = 'retry' and f.status = 'failed' then update fin_payments set status = 'posting', erp_error = null, updated_at = now() where id = p_id;
  elsif p_action = 'discard' and f.status = 'failed' then update fin_payments set status = 'cancelled', updated_at = now() where id = p_id; return;
  elsif p_action = 'cancel' and f.status = 'posted' then update fin_payments set status = 'cancelling', erp_error = null, updated_at = now() where id = p_id;
  else raise exception 'Không thực hiện được thao tác này ở trạng thái hiện tại';
  end if;
  perform erp_enqueue('fin_payment', p_id);
end $$;

-- ============ Danh sách cho màn hình ============
create or replace function fin_lookups() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform fin_guard('view');
  return jsonb_build_object(
    'projects', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'code', p.code, 'name', p.name, 'customer_id', p.customer_id, 'customer_name', c.name,
        'contract_value', coalesce(nullif(ct.value, 0), so.total)) order by p.code desc)
      from projects p left join partners c on c.id = p.customer_id left join sales_orders so on so.id = p.sales_order_id
      left join sales_contracts ct on ct.id = so.contract_id), '[]'),
    'customers', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name) from partners where kind in ('customer','both') and active), '[]'),
    'suppliers', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name) from partners where kind in ('supplier','both') and active), '[]'),
    'products', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'code', code, 'name', name) order by code) from products where active), '[]'));
end $$;

create or replace function fin_invoice_list(p_kind text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform fin_guard('view');
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.posting_date desc, x.code desc nulls last, x.erp_name desc) from (
    -- Hoá đơn đã có bên ERPNext (kể cả lập thẳng trong ERPNext)
    select i.id, i.code, m.erp_name, coalesce(i.source, 'erpnext') as source, i.source_ref, i.term_id, s.name as term_name,
      m.party_id, coalesce(c.name, m.party_name) as party_name, m.project_id, p.code as project_code,
      m.posting_date, m.due_date, m.bill_no, m.net_total, m.tax_total, m.grand_total, m.outstanding, m.is_return,
      case when m.docstatus = 2 then 'cancelled' when i.status = 'cancelling' then 'cancelling'
           when m.outstanding <= 0.5 then 'paid' when m.due_date < fin_today() then 'overdue'
           when m.outstanding < m.grand_total - 0.5 then 'partial' else 'unpaid' end as status,
      i.erp_error as error
    from fin_erp_invoices m left join fin_invoices i on i.id = m.invoice_id left join fin_payment_schedule s on s.id = i.term_id
      left join partners c on c.id = m.party_id left join projects p on p.id = m.project_id
    where m.kind = p_kind
    union all
    -- Yêu cầu đang gửi / bị ERPNext từ chối
    select i.id, i.code, i.erp_name, i.source, i.source_ref, i.term_id, s.name, i.party_id, c.name, i.project_id, p.code,
      i.posting_date, i.due_date, i.bill_no, null, null, i.amount, null, false, i.status, i.erp_error
    from fin_invoices i left join fin_payment_schedule s on s.id = i.term_id left join partners c on c.id = i.party_id left join projects p on p.id = i.project_id
    where i.kind = p_kind and i.status in ('posting','failed')
  ) x), '[]');
end $$;

create or replace function fin_billables(p_doctype text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform fin_guard('view');
  return coalesce((select jsonb_agg(jsonb_build_object('erp_name', b.erp_name, 'doctype', b.doctype, 'party_id', b.party_id,
      'party_name', coalesce(c.name, b.party_name), 'project_id', b.project_id, 'project_code', p.code, 'posting_date', b.posting_date,
      'net_total', b.net_total, 'grand_total', b.grand_total, 'per_billed', b.per_billed, 'stock_doc_id', d.id, 'doc_no', d.doc_no,
      'po_code', po.code, 'payment_terms', po.payment_terms,
      'term_billed', b.doctype <> 'Purchase Receipt' and exists (select 1 from fin_invoices i where i.project_id = b.project_id and i.source = 'term' and i.status in ('posting','submitted')),
      'pending_invoice', (select i.code from fin_invoices i where i.source_ref = b.erp_name and i.status in ('posting','cancelling') limit 1),
      'error', (select i.erp_error from fin_invoices i where i.source_ref = b.erp_name and i.status = 'failed' order by i.created_at desc limit 1))
      order by b.posting_date, b.erp_name)
    from fin_erp_billables b left join partners c on c.id = b.party_id left join projects p on p.id = b.project_id
      left join stock_docs d on d.id = b.stock_doc_id left join purchase_orders po on po.id = d.po_id
    where b.doctype = p_doctype and b.docstatus = 1 and not b.is_return and b.per_billed < 99.99
      and coalesce(b.erp_status, '') not in ('Closed','Cancelled')), '[]');
end $$;

create or replace function fin_payment_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform fin_guard('view');
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.paid_date desc, x.code desc nulls last, x.erp_name desc) from (
    select f.id, f.code, coalesce(e.erp_name, f.erp_name) as erp_name, f.direction, f.party_id, c.name as party_name, f.project_id, p.code as project_code,
      f.amount, f.method, f.paid_date, f.reference_no, f.note, f.status, f.erp_error as error, e.unallocated, s.name as term_name,
      coalesce((select jsonb_agg(jsonb_build_object('erp_invoice', a.erp_invoice, 'amount', a.amount)) from fin_payment_allocations a where a.payment_id = f.id), '[]') as refs
    from fin_payments f join partners c on c.id = f.party_id left join projects p on p.id = f.project_id
      left join fin_erp_payments e on e.payment_id = f.id and e.erp_name = f.erp_name left join fin_payment_schedule s on s.id = f.term_id
    union all
    select null, null, e.erp_name, e.direction, e.party_id, coalesce(c.name, e.party_name), e.project_id, p.code,
      e.amount, case when e.mode = 'Cash' then 'cash' else 'bank' end, e.posting_date, e.reference_no, null,
      case when e.docstatus = 2 then 'cancelled' else 'posted' end, null, e.unallocated, null, e.refs
    from fin_erp_payments e left join partners c on c.id = e.party_id left join projects p on p.id = e.project_id
    where e.payment_id is null
  ) x), '[]');
end $$;

-- Công nợ theo tuổi nợ: phải thu (sales) / phải trả (purchase) + tiền trả trước chưa cấn trừ
create or replace function fin_aging(p_kind text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare full_view boolean := fin_can_view();
begin
  if auth.uid() is null or p_kind not in ('sales','purchase')
     or not (full_view or (p_kind = 'sales' and fin_can_view_own())) then
    raise exception 'Không có quyền xem công nợ';
  end if;
  return jsonb_build_object(
    'as_of', fin_today(),
    'items', coalesce((select jsonb_agg(to_jsonb(x) order by x.days_overdue desc, x.party_name, x.erp_name) from (
      select m.erp_name, m.party_id, coalesce(c.name, m.party_name) as party_name, m.project_id, p.code as project_code,
        m.posting_date, coalesce(m.due_date, m.posting_date) as due_date, m.bill_no, m.grand_total, m.outstanding,
        greatest(0, fin_today() - coalesce(m.due_date, m.posting_date)) as days_overdue,
        case when fin_today() <= coalesce(m.due_date, m.posting_date) then 'current'
             when fin_today() - coalesce(m.due_date, m.posting_date) <= 30 then 'd30'
             when fin_today() - coalesce(m.due_date, m.posting_date) <= 60 then 'd60'
             when fin_today() - coalesce(m.due_date, m.posting_date) <= 90 then 'd90'
             else 'd90p' end as bucket
      from fin_erp_invoices m left join partners c on c.id = m.party_id left join projects p on p.id = m.project_id
      where m.kind = p_kind and m.docstatus = 1 and abs(m.outstanding) > 0.5
        and (full_view or fin_is_own(m.party_id, m.project_id))) x), '[]'),
    'advances', coalesce((select jsonb_agg(to_jsonb(a)) from (
      select e.erp_name, e.party_id, coalesce(c.name, e.party_name) as party_name, e.project_id, p.code as project_code, e.posting_date, e.unallocated as amount
      from fin_erp_payments e left join partners c on c.id = e.party_id left join projects p on p.id = e.project_id
      where e.direction = case p_kind when 'sales' then 'receive' else 'pay' end and e.docstatus = 1 and e.unallocated > 0.5
        and (full_view or fin_is_own(e.party_id, e.project_id))) a), '[]'));
end $$;

-- ============ Giá vốn & lãi lỗ theo mã đơn ============
create or replace function fin_rate(p_workstation uuid) returns numeric language sql stable security definer set search_path = public as $$
  select coalesce((select rate from fin_hour_rates where workstation_id = p_workstation),
                  (select hour_rate from workstations where id = p_workstation), 0);
$$;
create or replace function fin_material_price(p_material uuid) returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(
    (select l.unit_price from po_lines l join purchase_orders o on o.id = l.po_id
      where l.material_id = p_material and o.status in ('approved','sent','partial','received','closed') and l.unit_price > 0
      order by o.order_date desc, o.created_at desc limit 1),
    (select c.unit_cost from stock_ledger s join stock_ledger_costs c on c.ledger_id = s.id
      where s.material_id = p_material and c.unit_cost > 0 order by s.at desc, s.id desc limit 1), 0);
$$;
-- BOM dùng để lập dự toán: theo lệnh sản xuất của đơn, không có thì BOM hiệu lực của thành phẩm
create or replace function fin_project_bom(p_project uuid) returns uuid language sql stable security definer set search_path = public as $$
  select coalesce(
    (select bom_id from work_orders where project_id = p_project and status <> 'cancelled' order by created_at desc limit 1),
    (select b.id from bom b join projects p on p.product_id = b.product_id where p.id = p_project and b.is_active limit 1));
$$;

create or replace function fin_pnl_calc(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  revenue numeric; contract numeric; material numeric; wip numeric; fg_made numeric; fg_out numeric; fg_extra numeric;
  labor numeric; hours numeric; hours_norate numeric; other numeric; services numeric; bought numeric; est_mat numeric; est_lab numeric;
  collected numeric; receivable numeric; total numeric; bom_ uuid; pqty numeric; so_total numeric;
begin
  select coalesce(sum(l.net_amount), 0) into revenue from fin_erp_invoice_lines l join fin_erp_invoices m on m.erp_name = l.erp_name
   where m.kind = 'sales' and m.docstatus = 1 and l.project_id = p_project;
  -- Giá trị hợp đồng chưa VAT: theo kế hoạch thu, không có thì theo đơn bán
  select sum(amount / (1 + vat_rate / 100)) into contract from fin_payment_schedule where project_id = p_project;
  if contract is null then
    select coalesce(nullif((to_jsonb(s)->>'subtotal')::numeric, 0), s.total) into so_total from projects p join sales_orders s on s.id = p.sales_order_id where p.id = p_project;
    contract := coalesce(so_total, 0);
  end if;
  -- Vật tư tiêu hao: xuất cho đơn + tiêu hao khi hoàn thành LSX, trừ vật tư nhập trả lại
  select coalesce(-sum(c.value), 0) into material from stock_ledger s join stock_ledger_costs c on c.ledger_id = s.id
   where s.project_id = p_project
     and ((s.source = 'issue' and coalesce(s.erp_voucher_type,'') <> 'Delivery Note')
       or (s.source = 'receipt' and s.erp_voucher_type = 'Stock Entry'));
  select coalesce(sum(c.value), 0) into wip from stock_ledger s join stock_ledger_costs c on c.ledger_id = s.id
    join warehouses w on w.id = s.warehouse_id where s.project_id = p_project and w.code = 'XUONG';
  select coalesce(sum(value) filter (where erp_voucher_type = 'Stock Entry' and qty > 0), 0),
         coalesce(-sum(value) filter (where erp_voucher_type in ('Delivery Note','Sales Invoice')), 0)
    into fg_made, fg_out from product_ledger where project_id = p_project;
  -- Thành phẩm giao mà không do đơn này sản xuất (lấy từ tồn kho) mới cộng thêm, tránh tính trùng vật tư
  fg_extra := greatest(0, fg_out - fg_made);
  select coalesce(sum(j.actual_hours * fin_rate(j.workstation_id)), 0), coalesce(sum(j.actual_hours), 0),
         coalesce(sum(j.actual_hours) filter (where fin_rate(j.workstation_id) = 0), 0)
    into labor, hours, hours_norate from job_cards j join work_orders w on w.id = j.work_order_id where w.project_id = p_project;
  select coalesce(sum(cost), 0) into other from project_issues where project_id = p_project;
  -- Mua ngoài không qua kho (dịch vụ, gia công, vận chuyển…) gắn mã đơn
  select coalesce(sum(l.net_amount) filter (where l.material_id is null and l.product_id is null), 0),
         coalesce(sum(l.net_amount) filter (where l.material_id is not null), 0)
    into services, bought from fin_erp_invoice_lines l join fin_erp_invoices m on m.erp_name = l.erp_name
   where m.kind = 'purchase' and m.docstatus = 1 and l.project_id = p_project;
  bom_ := fin_project_bom(p_project);
  select coalesce(qty, 1) into pqty from projects where id = p_project;
  select coalesce(sum(i.qty * pqty * fin_material_price(i.material_id)), 0) into est_mat from bom_items i where i.bom_id = bom_;
  select coalesce(sum(o.hours * pqty * fin_rate(o.workstation_id)), 0) into est_lab
    from routing_ops o join bom b on b.routing_id = o.routing_id where b.id = bom_;
  select coalesce(sum(grand_total - outstanding), 0), coalesce(sum(outstanding), 0) into collected, receivable
    from fin_erp_invoices where kind = 'sales' and docstatus = 1 and project_id = p_project;
  collected := collected + coalesce((select sum(unallocated) from fin_erp_payments where direction = 'receive' and docstatus = 1 and project_id = p_project), 0);
  total := material + fg_extra + labor + other + services;
  return jsonb_build_object('revenue', round(revenue), 'contract_net', round(contract), 'material', round(material), 'wip', round(wip),
    'fg_made', round(fg_made), 'fg_delivered', round(fg_out), 'fg_extra', round(fg_extra), 'labor', round(labor), 'hours', round(hours, 2),
    'hours_without_rate', round(hours_norate, 2), 'other', round(other), 'services', round(services), 'material_purchased', round(bought),
    'total_cost', round(total), 'profit', round(revenue - total),
    'margin_pct', case when revenue > 0 then round(100 * (revenue - total) / revenue, 1) end,
    'expected_profit', case when contract > 0 then round(contract - greatest(total, est_mat + est_lab)) end,
    'est_material', round(est_mat), 'est_labor', round(est_lab), 'est_total', round(est_mat + est_lab),
    'collected', round(collected), 'receivable', round(receivable));
end $$;

create or replace function fin_pnl_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform fin_guard('view');
  return coalesce((select jsonb_agg(jsonb_build_object('project_id', p.id, 'code', p.code, 'name', p.name, 'status', p.status,
      'customer_name', c.name) || fin_pnl_calc(p.id) order by p.code desc)
    from projects p left join partners c on c.id = p.customer_id), '[]');
end $$;

create or replace function fin_project_pnl(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare bom_ uuid; pqty numeric;
begin
  perform fin_guard('view');
  bom_ := fin_project_bom(p_project);
  select coalesce(qty, 1) into pqty from projects where id = p_project;
  return jsonb_build_object(
    'project', (select jsonb_build_object('id', p.id, 'code', p.code, 'name', p.name, 'status', p.status, 'qty', p.qty, 'customer_name', c.name,
                  'bom_version', (select version from bom where id = bom_))
                from projects p left join partners c on c.id = p.customer_id where p.id = p_project),
    'summary', fin_pnl_calc(p_project),
    'materials', coalesce((select jsonb_agg(jsonb_build_object('code', m.code, 'name', m.name, 'unit', u.code,
          'est_qty', coalesce(e.qty, 0), 'price', fin_material_price(m.id), 'est_cost', round(coalesce(e.qty, 0) * fin_material_price(m.id)),
          'act_qty', coalesce(a.qty, 0), 'act_cost', round(coalesce(a.value, 0))) order by m.code)
        from (select material_id, sum(qty) * pqty as qty from bom_items where bom_id = bom_ group by material_id) e
        full join (select s.material_id, -sum(s.qty) as qty, -sum(c.value) as value from stock_ledger s join stock_ledger_costs c on c.ledger_id = s.id
                    where s.project_id = p_project and ((s.source = 'issue' and coalesce(s.erp_voucher_type,'') <> 'Delivery Note')
                       or (s.source = 'receipt' and s.erp_voucher_type = 'Stock Entry')) group by s.material_id) a on a.material_id = e.material_id
        join materials m on m.id = coalesce(e.material_id, a.material_id) left join units u on u.id = m.unit_id), '[]'),
    'labor', coalesce((select jsonb_agg(jsonb_build_object('work_order', w.code, 'seq', j.seq, 'operation', j.operation, 'workstation', j.workstation,
          'planned_hours', round(j.planned_hours, 2), 'actual_hours', round(j.actual_hours, 2), 'rate', fin_rate(j.workstation_id),
          'cost', round(j.actual_hours * fin_rate(j.workstation_id))) order by w.code, j.seq)
        from job_cards j join work_orders w on w.id = j.work_order_id where w.project_id = p_project), '[]'),
    'issues', coalesce((select jsonb_agg(jsonb_build_object('title', title, 'status', status, 'cost', cost) order by created_at)
        from project_issues where project_id = p_project and coalesce(cost, 0) <> 0), '[]'),
    'documents', coalesce((select jsonb_agg(jsonb_build_object('erp_name', x.erp_name, 'kind', x.kind, 'posting_date', x.posting_date,
          'party_name', x.party_name, 'net', round(x.net), 'service', round(x.service)) order by x.posting_date, x.erp_name)
        from (select m.erp_name, m.kind, m.posting_date, m.party_name, sum(l.net_amount) as net,
                     coalesce(sum(l.net_amount) filter (where l.material_id is null and l.product_id is null), 0) as service
                from fin_erp_invoice_lines l join fin_erp_invoices m on m.erp_name = l.erp_name
               where l.project_id = p_project and m.docstatus = 1 group by m.erp_name, m.kind, m.posting_date, m.party_name) x), '[]'));
end $$;

create or replace function fin_rate_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform fin_guard('view');
  return coalesce((select jsonb_agg(jsonb_build_object('workstation_id', w.id, 'code', w.code, 'name', w.name, 'rate', fin_rate(w.id),
      'set_by_finance', r.workstation_id is not null, 'updated_at', r.updated_at) order by w.code)
    from workstations w left join fin_hour_rates r on r.workstation_id = w.id where w.active), '[]');
end $$;
create or replace function fin_set_hour_rate(p_workstation uuid, p_rate numeric) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform fin_guard('update');
  if p_rate is null then delete from fin_hour_rates where workstation_id = p_workstation; return; end if;
  if p_rate < 0 then raise exception 'Đơn giá giờ không được âm'; end if;
  insert into fin_hour_rates(workstation_id, rate, updated_by) values (p_workstation, p_rate, auth.uid())
  on conflict (workstation_id) do update set rate = excluded.rate, updated_by = excluded.updated_by, updated_at = now();
end $$;

-- ============ Đồng bộ ERPNext ============
insert into outbox_entities(entity, module) values ('fin_invoice','finance'), ('fin_payment','finance') on conflict do nothing;

create or replace function bridge_finance_payload(p_entity text, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  perform bridge_guard();
  case p_entity
  when 'fin_invoice' then
    select to_jsonb(i) || jsonb_build_object(
      'project_code', p.code, 'product_name', pr.name,
      'term', (select jsonb_build_object('seq', s.seq, 'name', s.name, 'percent', s.percent, 'condition', s.condition) from fin_payment_schedule s where s.id = i.term_id),
      'so_erp', (select erp_name from erp_links where entity = 'sales_order' and entity_id = p.sales_order_id),
      'lines', coalesce((select jsonb_agg(to_jsonb(l) order by l.position) from fin_invoice_lines l where l.invoice_id = i.id), '[]'),
      -- Tạm ứng được cấn vào hoá đơn: của đúng đợt này, hoặc của mã đơn mà không gắn đợt
      'advances', coalesce((select jsonb_agg(jsonb_build_object('erp_name', e.erp_name, 'unallocated', e.unallocated) order by e.posting_date, e.erp_name)
          from fin_erp_payments e left join fin_payments f on f.id = e.payment_id
          where i.kind = 'sales' and e.direction = 'receive' and e.docstatus = 1 and e.unallocated > 0.5 and e.party_id = i.party_id
            -- hoá đơn theo đợt: tạm ứng của đúng đợt hoặc không gắn đợt; hoá đơn giao hàng/đơn bán: mọi tạm ứng của mã đơn
            and e.project_id = i.project_id and (i.source <> 'term' or f.term_id is null or f.term_id = i.term_id)), '[]'))
      into r from fin_invoices i left join projects p on p.id = i.project_id left join products pr on pr.id = p.product_id where i.id = p_id;
  when 'fin_payment' then
    select to_jsonb(f) || jsonb_build_object('project_code', (select code from projects where id = f.project_id),
      'term_name', (select name from fin_payment_schedule where id = f.term_id),
      'allocations', coalesce((select jsonb_agg(jsonb_build_object('erp_invoice', a.erp_invoice, 'amount', a.amount)) from fin_payment_allocations a where a.payment_id = f.id), '[]'))
      into r from fin_payments f where f.id = p_id;
  else raise exception 'entity không hỗ trợ: %', p_entity;
  end case;
  return r;
end $$;

create or replace function bridge_fin_synced(p_entity text, p_id uuid, p_erp text, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform bridge_guard();
  if p_entity = 'fin_invoice' then
    update fin_invoices set status = p_status, erp_name = coalesce(p_erp, erp_name), erp_error = null, updated_at = now() where id = p_id;
    update fin_erp_invoices set invoice_id = p_id where erp_name = p_erp;
  else
    update fin_payments set status = p_status, erp_name = coalesce(p_erp, erp_name), erp_error = null, updated_at = now() where id = p_id;
    update fin_erp_payments set payment_id = p_id where erp_name = p_erp;
  end if;
  perform fin_push_contract_terms(null);
end $$;

-- Lỗi ERPNext: trả về chứng từ. Thông điệp ERPNext có thể chứa số tiền → không để lại ở outbox (thủ kho đọc được).
create or replace function bridge_on_failed_fin_invoice(p_id uuid, p_error text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform bridge_guard();
  update fin_invoices set status = case when status = 'cancelling' then 'submitted' else 'failed' end, erp_error = left(p_error, 1000), updated_at = now() where id = p_id;
  update integration_outbox set last_error = 'ERPNext từ chối chứng từ tài chính — xem ở phân hệ Tài chính' where entity = 'fin_invoice' and entity_id = p_id and status = 'failed';
end $$;
create or replace function bridge_on_failed_fin_payment(p_id uuid, p_error text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform bridge_guard();
  update fin_payments set status = case when status = 'cancelling' then 'posted' else 'failed' end, erp_error = left(p_error, 1000), updated_at = now() where id = p_id;
  update integration_outbox set last_error = 'ERPNext từ chối chứng từ tài chính — xem ở phân hệ Tài chính' where entity = 'fin_payment' and entity_id = p_id and status = 'failed';
end $$;

create or replace function fin_link_id(p_entity text, p_name text) returns uuid language sql stable security definer set search_path = public as $$
  select entity_id from erp_links where entity = p_entity and erp_name = p_name limit 1;
$$;

create or replace function bridge_fin_apply_invoices(p_docs jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare d jsonb; l jsonb; k text; inv uuid; grand numeric; n int := 0;
begin
  perform bridge_guard();
  for d in select value from jsonb_array_elements(p_docs) loop
    k := case d->>'doctype' when 'Sales Invoice' then 'sales' else 'purchase' end;
    select id into inv from fin_invoices where kind = k and (id::text = nullif(d->>'custom_supabase_id','') or erp_name = d->>'name') limit 1;
    grand := coalesce(nullif((d->>'rounded_total')::numeric, 0), (d->>'grand_total')::numeric, 0);
    insert into fin_erp_invoices(erp_name, kind, party_id, party_name, project_id, posting_date, due_date, bill_no, net_total, tax_total, grand_total,
        outstanding, docstatus, erp_status, is_return, return_against, invoice_id, erp_modified, synced_at)
    values (d->>'name', k, fin_link_id(case k when 'sales' then 'customer' else 'supplier' end, d->>'party'), d->>'party',
        coalesce(fin_link_id('project', d->>'project'),
                 (select fin_link_id('project', x->>'project') from jsonb_array_elements(coalesce(d->'items','[]')) x where nullif(x->>'project','') is not null limit 1)),
        (d->>'posting_date')::date, (d->>'due_date')::date, nullif(d->>'bill_no',''), (d->>'net_total')::numeric, grand - (d->>'net_total')::numeric, grand,
        case when (d->>'docstatus')::int = 2 then 0 else coalesce((d->>'outstanding_amount')::numeric, 0) end,
        (d->>'docstatus')::int, d->>'status', coalesce((d->>'is_return')::int, 0) = 1, nullif(d->>'return_against',''), inv, d->>'modified', now())
    on conflict (erp_name) do update set party_id = excluded.party_id, party_name = excluded.party_name, project_id = excluded.project_id,
        posting_date = excluded.posting_date, due_date = excluded.due_date, bill_no = excluded.bill_no, net_total = excluded.net_total,
        tax_total = excluded.tax_total, grand_total = excluded.grand_total, outstanding = excluded.outstanding, docstatus = excluded.docstatus,
        erp_status = excluded.erp_status, is_return = excluded.is_return, return_against = excluded.return_against,
        invoice_id = coalesce(excluded.invoice_id, fin_erp_invoices.invoice_id), erp_modified = excluded.erp_modified, synced_at = now();
    delete from fin_erp_invoice_lines where erp_name = d->>'name';
    for l in select value from jsonb_array_elements(coalesce(d->'items','[]')) loop
      insert into fin_erp_invoice_lines(erp_name, idx, item_code, item_name, project_id, material_id, product_id, qty, net_amount)
      values (d->>'name', (l->>'idx')::int, l->>'item_code', l->>'item_name', fin_link_id('project', coalesce(nullif(l->>'project',''), d->>'project')),
              fin_link_id('material', l->>'item_code'), fin_link_id('product', l->>'item_code'), coalesce((l->>'qty')::numeric, 0), coalesce((l->>'net_amount')::numeric, 0));
    end loop;
    -- Huỷ thẳng trong ERPNext → yêu cầu trên web cũng chuyển "đã huỷ"
    if (d->>'docstatus')::int = 2 and inv is not null then
      update fin_invoices set status = 'cancelled', updated_at = now() where id = inv and erp_name = d->>'name' and status <> 'cancelled';
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function bridge_fin_apply_payments(p_docs jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare d jsonb; dir text; pay uuid; n int := 0;
begin
  perform bridge_guard();
  for d in select value from jsonb_array_elements(p_docs) loop
    continue when d->>'party_type' not in ('Customer','Supplier') or d->>'payment_type' not in ('Receive','Pay');
    -- Chỉ lấy thu từ khách và chi cho NCC (hoàn tiền đi ngược chiều để kế toán xử lý trong ERPNext)
    continue when (d->>'payment_type' = 'Receive') <> (d->>'party_type' = 'Customer');
    dir := case d->>'payment_type' when 'Receive' then 'receive' else 'pay' end;
    select id into pay from fin_payments where direction = dir and (id::text = nullif(d->>'custom_supabase_id','') or erp_name = d->>'name') limit 1;
    insert into fin_erp_payments(erp_name, direction, party_id, party_name, project_id, posting_date, amount, unallocated, mode, reference_no, docstatus, payment_id, refs, erp_modified, synced_at)
    values (d->>'name', dir, fin_link_id(case dir when 'receive' then 'customer' else 'supplier' end, d->>'party'), d->>'party',
      fin_link_id('project', d->>'project'), (d->>'posting_date')::date, coalesce((d->>'paid_amount')::numeric, 0),
      case when (d->>'docstatus')::int = 2 then 0 else coalesce((d->>'unallocated_amount')::numeric, 0) end,
      d->>'mode_of_payment', d->>'reference_no', (d->>'docstatus')::int, pay,
      coalesce((select jsonb_agg(jsonb_build_object('erp_invoice', x->>'reference_name', 'amount', (x->>'allocated_amount')::numeric)) from jsonb_array_elements(coalesce(d->'references','[]')) x), '[]'),
      d->>'modified', now())
    on conflict (erp_name) do update set party_id = excluded.party_id, project_id = excluded.project_id, posting_date = excluded.posting_date,
      amount = excluded.amount, unallocated = excluded.unallocated, mode = excluded.mode, reference_no = excluded.reference_no,
      docstatus = excluded.docstatus, payment_id = coalesce(excluded.payment_id, fin_erp_payments.payment_id), refs = excluded.refs,
      erp_modified = excluded.erp_modified, synced_at = now();
    if (d->>'docstatus')::int = 2 and pay is not null then
      update fin_payments set status = 'cancelled', updated_at = now() where id = pay and erp_name = d->>'name' and status <> 'cancelled';
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function bridge_fin_apply_billables(p_docs jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare d jsonb; sd uuid; n int := 0;
begin
  perform bridge_guard();
  for d in select value from jsonb_array_elements(p_docs) loop
    sd := case when d->>'doctype' = 'Purchase Receipt' then fin_link_id('stock_doc', d->>'name') end;
    insert into fin_erp_billables(erp_name, doctype, party_id, party_name, project_id, stock_doc_id, posting_date, net_total, grand_total, per_billed, erp_status, docstatus, is_return, erp_modified, synced_at)
    values (d->>'name', d->>'doctype', fin_link_id(case when d->>'doctype' = 'Purchase Receipt' then 'supplier' else 'customer' end, d->>'party'), d->>'party',
      coalesce(fin_link_id('project', d->>'project'), (select project_id from stock_docs where id = sd)), sd, (d->>'posting_date')::date,
      coalesce((d->>'net_total')::numeric, 0), coalesce((d->>'grand_total')::numeric, 0), coalesce((d->>'per_billed')::numeric, 0), d->>'status',
      (d->>'docstatus')::int, coalesce((d->>'is_return')::int, 0) = 1, d->>'modified', now())
    on conflict (erp_name) do update set party_id = excluded.party_id, project_id = excluded.project_id, stock_doc_id = excluded.stock_doc_id,
      posting_date = excluded.posting_date, net_total = excluded.net_total, grand_total = excluded.grand_total, per_billed = excluded.per_billed,
      erp_status = excluded.erp_status, docstatus = excluded.docstatus, is_return = excluded.is_return, erp_modified = excluded.erp_modified, synced_at = now();
    n := n + 1;
  end loop;
  return n;
end $$;

-- Chứng từ còn "mở" bên repo (để bridge hỏi lại ERPNext) + chữ ký để chỉ đọc lại bản đã đổi
create or replace function bridge_fin_open() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform bridge_guard();
  return jsonb_build_object(
    'sales', coalesce((select jsonb_object_agg(erp_name, concat(erp_modified, '|', round(outstanding))) from fin_erp_invoices where kind = 'sales' and docstatus = 1 and abs(outstanding) > 0.5), '{}'),
    'purchase', coalesce((select jsonb_object_agg(erp_name, concat(erp_modified, '|', round(outstanding))) from fin_erp_invoices where kind = 'purchase' and docstatus = 1 and abs(outstanding) > 0.5), '{}'),
    'payment', coalesce((select jsonb_object_agg(erp_name, concat(erp_modified, '|', round(unallocated))) from fin_erp_payments where docstatus = 1 and unallocated > 0.5), '{}'),
    'Purchase Receipt', coalesce((select jsonb_object_agg(erp_name, concat(erp_modified, '|', round(per_billed))) from fin_erp_billables where doctype = 'Purchase Receipt' and docstatus = 1 and per_billed < 99.99), '{}'),
    'Delivery Note', coalesce((select jsonb_object_agg(erp_name, concat(erp_modified, '|', round(per_billed))) from fin_erp_billables where doctype = 'Delivery Note' and docstatus = 1 and per_billed < 99.99), '{}'),
    'Sales Order', coalesce((select jsonb_object_agg(erp_name, concat(erp_modified, '|', round(per_billed))) from fin_erp_billables where doctype = 'Sales Order' and docstatus = 1 and per_billed < 99.99), '{}'));
end $$;

create or replace function bridge_fin_check_due() returns int language plpgsql security definer set search_path = public as $$
begin
  perform bridge_guard();
  perform fin_push_contract_terms(null);
  return fin_notify_due(null);
end $$;

-- ============ Cấp / thu quyền gọi hàm ============
do $$
declare f text;
begin
  -- người dùng web
  foreach f in array array['fin_can_view()','fin_guard(text)','fin_check_due()','fin_can_view_own()','fin_schedule(uuid)','fin_plan_save(uuid,jsonb)','fin_import_contract(uuid,boolean)',
    'fin_invoice_create(jsonb)','fin_invoice_action(uuid,text)','fin_payment_create(jsonb,jsonb)','fin_payment_action(uuid,text)','fin_lookups()',
    'fin_invoice_list(text)','fin_billables(text)','fin_payment_list()','fin_aging(text)','fin_pnl_list()','fin_project_pnl(uuid)','fin_rate_list()',
    'fin_set_hour_rate(uuid,numeric)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  -- nội bộ: chỉ gọi từ hàm khác
  foreach f in array array['fin_is_own(uuid,uuid)','fin_notify_accountants(text,text,text)','fin_term_collected(uuid)','fin_term_pending(uuid)','fin_term_billed(uuid)',
    'fin_notify_due(uuid)','fin_apply_milestones(uuid)','fin_step_changed()','fin_rate(uuid)','fin_material_price(uuid)','fin_project_bom(uuid)','fin_pnl_calc(uuid)','fin_link_id(text,text)','fin_push_contract_terms(uuid)','fin_sync_contract(uuid)','fin_contract_changed()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array['bridge_finance_payload(text,uuid)','bridge_fin_synced(text,uuid,text,text)','bridge_on_failed_fin_invoice(uuid,text)',
    'bridge_on_failed_fin_payment(uuid,text)','bridge_fin_apply_invoices(jsonb)','bridge_fin_apply_payments(jsonb)','bridge_fin_apply_billables(jsonb)',
    'bridge_fin_open()','bridge_fin_check_due()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    if exists (select 1 from pg_roles where rolname = 'alda_bridge') then execute format('grant execute on function %s to alda_bridge', f); end if;
  end loop;
end $$;

-- Hợp đồng đã hiệu lực trước khi có phân hệ Tài chính → dựng kế hoạch thu
select fin_sync_contract(id) from sales_contracts where status in ('active','expired','closed');
