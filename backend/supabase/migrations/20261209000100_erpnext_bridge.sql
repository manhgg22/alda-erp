-- 0044 — Cầu nối ERPNext 16 (phương án C, Hướng 2: ERPNext giữ sổ kho & BOM)
--
-- Phân vai:
--   * Repo (Supabase) vẫn là nơi người dùng thao tác: lập phiếu nhập/xuất/điều chuyển, kiểm kê,
--     sổ cắt Heat No., hàn/WPS, đơn hàng T0–T9, PR/PO, GoBot.
--   * ERPNext là SỔ GỐC của tồn kho + giá vốn + BOM/Routing/Work Order + kế toán.
--   * Bấm "Ghi sổ" ở repo  → phiếu chuyển 'posting' + xếp hàng outbox → alda-bridge tạo & submit
--     chứng từ ERPNext (Stock Entry / Purchase Receipt) → ERPNext trả về → phiếu 'posted'.
--     Nếu ERPNext từ chối (thiếu tồn, thiếu Heat No. cho vật tư theo lô…) → phiếu quay về 'draft'
--     kèm erp_error để người lập sửa.
--   * stock_ledger KHÔNG còn do repo tự ghi: nó là BẢN SAO (mirror) của Stock Ledger Entry ERPNext,
--     do bridge chép về (kể cả bút toán sinh trong ERPNext: Work Order, Purchase Receipt…).
--     Nhờ vậy mọi báo cáo/truy xuất cũ của repo vẫn chạy, nhưng số liệu là số của ERPNext.
--   * BOM: soạn & duyệt (submit = khoá Rev) trong ERPNext; bridge chép BOM đã duyệt (bảng exploded,
--     tức vật tư lá) về bom/bom_items để "PR phần còn thiếu theo BOM dự án" vẫn chạy.
--     BOM cũ soạn trong repo được đẩy sang ERPNext ở dạng NHÁP để kỹ thuật rà rồi duyệt.
--
-- Bridge đăng nhập Postgres bằng role riêng `alda_bridge` (tạo bằng bridge/scripts/setup-db.ts,
-- mật khẩu ở bridge/.env). Role này chỉ được EXECUTE các hàm bridge_* bên dưới.

-- ============ Trạng thái chứng từ kho ============
alter table stock_docs drop constraint stock_docs_status_check;
alter table stock_docs add constraint stock_docs_status_check
  check (status in ('draft','posting','posted','in_transit','cancelled'));
alter table stock_docs add column erp_doctype text, add column erp_name text, add column erp_error text;

alter table stocktakes drop constraint stocktakes_status_check;
alter table stocktakes add constraint stocktakes_status_check
  check (status in ('draft','counting','posting','closed','cancelled'));
alter table stocktakes add column erp_doctype text, add column erp_name text, add column erp_error text;

-- ============ Sổ kho = bản sao ERPNext ============
alter table stock_ledger add column erp_sle text unique,          -- Stock Ledger Entry.name
                         add column erp_voucher_type text,
                         add column erp_voucher_no text,
                         add column project_id uuid references projects(id);
create index if not exists stock_ledger_erp_voucher_idx on stock_ledger(erp_voucher_no);
-- Giá vốn lấy thẳng từ ERPNext (valuation_rate / stock_value_difference), không tự tính nữa.
drop trigger if exists stock_cost_entry on stock_ledger;

-- Nhu cầu vật tư dự án: tính cả xuất kho sinh trong ERPNext (Work Order/Stock Entry gắn Project).
create or replace view project_material_needs with (security_invoker = true) as
select p.id as project_id, bi.material_id,
       sum(bi.qty * p.qty) as required_qty,
       coalesce((select -sum(sl.qty) from stock_ledger sl left join stock_docs d on d.id = sl.doc_id
                  where coalesce(sl.project_id, d.project_id) = p.id and sl.material_id = bi.material_id and sl.qty < 0), 0) as issued_qty
from projects p
join bom b on b.product_id = p.product_id and b.is_active
join bom_items bi on bi.bom_id = b.id
group by p.id, bi.material_id;

-- ============ BOM do ERPNext quản ============
alter table bom add column erp_name text unique, add column erp_status text, add column erp_synced_at timestamptz;

-- Dòng BOM đã thuộc ERPNext thì không sửa ở repo (sửa trong ERPNext → tạo BOM mới = Rev mới).
create function protect_erp_bom() returns trigger language plpgsql as $$
declare managed boolean;
begin
  if current_user in ('anon','authenticated') then
    if tg_table_name = 'bom' then
      managed := (case when tg_op = 'INSERT' then new.erp_name else old.erp_name end) is not null
                 or (tg_op = 'UPDATE' and new.erp_name is distinct from old.erp_name);
    else
      select b.erp_name is not null into managed from bom b
       where b.id = case when tg_op = 'DELETE' then old.bom_id else new.bom_id end;
    end if;
    if coalesce(managed, false) then
      raise exception 'BOM này do ERPNext quản lý (đã duyệt). Sửa trong ERPNext để tạo Rev mới.';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger bom_erp_guard before insert or update or delete on bom for each row execute function protect_erp_bom();
create trigger bom_items_erp_guard before insert or update or delete on bom_items for each row execute function protect_erp_bom();

-- ============ Outbox & liên kết mã ============
create table integration_outbox (
  id bigint generated always as identity primary key,
  entity text not null check (entity in ('unit','category','warehouse','partner','material','product','project','bom','stock_doc','stocktake')),
  entity_id uuid not null,
  status text not null default 'pending' check (status in ('pending','processing','done','failed')),
  attempts int not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  next_attempt_at timestamptz not null default now(),
  done_at timestamptz
);
create unique index integration_outbox_pending_uq on integration_outbox(entity, entity_id) where status = 'pending';
create index integration_outbox_due_idx on integration_outbox(next_attempt_at) where status = 'pending';

create table erp_links (
  entity text not null,                -- unit/category/warehouse/supplier/customer/material/product/project/bom/stock_doc/stock_doc_line/stocktake
  entity_id uuid not null,
  erp_doctype text not null,
  erp_name text not null,
  synced_at timestamptz not null default now(),
  primary key (entity, entity_id),
  unique (erp_doctype, erp_name, entity)
);

create table bridge_state (key text primary key, value text, updated_at timestamptz not null default now());

alter table integration_outbox enable row level security;
alter table erp_links enable row level security;
alter table bridge_state enable row level security;
revoke all on integration_outbox, erp_links, bridge_state from public, anon, authenticated;
-- Người có quyền kho/quản trị được xem tình trạng đồng bộ (màn hình theo dõi), không ghi.
grant select on integration_outbox, erp_links to authenticated;
create policy outbox_read on integration_outbox for select to authenticated using (is_admin() or has_perm('warehouse','view'));
create policy erp_links_read on erp_links for select to authenticated using (is_admin() or has_perm('warehouse','view') or has_perm('catalog','view'));

create function erp_enqueue(p_entity text, p_id uuid) returns void
language sql security definer set search_path = public as $$
  insert into integration_outbox(entity, entity_id) values (p_entity, p_id)
  on conflict (entity, entity_id) where status = 'pending' do update set next_attempt_at = now();
  select pg_notify('erp_outbox', p_entity);
$$;
revoke all on function erp_enqueue(text, uuid) from public, anon, authenticated;

-- Danh mục đổi → đẩy sang ERPNext
create function erp_enqueue_trigger() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform erp_enqueue(tg_argv[0], new.id);
  return new;
end $$;
create trigger erp_sync after insert or update on units              for each row execute function erp_enqueue_trigger('unit');
create trigger erp_sync after insert or update on material_categories for each row execute function erp_enqueue_trigger('category');
create trigger erp_sync after insert or update on warehouses         for each row execute function erp_enqueue_trigger('warehouse');
create trigger erp_sync after insert or update on partners           for each row execute function erp_enqueue_trigger('partner');
create trigger erp_sync after insert or update on materials          for each row execute function erp_enqueue_trigger('material');
create trigger erp_sync after insert or update on products           for each row execute function erp_enqueue_trigger('product');
create trigger erp_sync after insert or update on projects           for each row execute function erp_enqueue_trigger('project');

-- ============ Ghi sổ = gửi sang ERPNext ============
create or replace function post_stock_doc(p_doc uuid) returns void
language plpgsql security definer set search_path = public as $$
declare d stock_docs; l stock_doc_lines; available numeric; module text;
begin
  select * into d from stock_docs where id = p_doc for update;
  if not found then raise exception 'Stock document not found'; end if;
  module := case d.doc_type when 'receipt' then 'warehouse.in' when 'issue' then 'warehouse.out' else 'warehouse.transfer' end;
  if auth.uid() is null or not has_perm(module,'edit') or not (has_perm('warehouse','edit') or has_perm('warehouse','approve')) then
    raise exception 'Stock posting denied';
  end if;
  if d.status in ('posted','posting') then return; end if;
  if d.status not in ('draft','in_transit') then raise exception 'Stock document is not a draft'; end if;
  perform 1 from stock_doc_lines where doc_id = p_doc order by id for update;
  if not found then raise exception 'Stock document has no lines'; end if;
  if d.doc_type <> 'receipt' and d.from_warehouse_id is null or d.doc_type <> 'issue' and d.to_warehouse_id is null then raise exception 'Warehouse required'; end if;
  if d.doc_type = 'transfer' and d.from_warehouse_id = d.to_warehouse_id then raise exception 'Choose different warehouses'; end if;
  for l in select * from stock_doc_lines where doc_id = p_doc order by id loop
    if l.from_bin_id is not null and not exists (select 1 from bin_locations where id = l.from_bin_id and warehouse_id = d.from_warehouse_id)
       or l.to_bin_id is not null and not exists (select 1 from bin_locations where id = l.to_bin_id and warehouse_id = d.to_warehouse_id) then
      raise exception 'Bin belongs to another warehouse';
    end if;
    if exists (select 1 from materials m where m.id = l.material_id and m.track_lot)
       and coalesce(nullif(l.heat_no,''), nullif(l.lot_no,'')) is null then
      raise exception 'Vật tư quản lý theo lô/Heat: phải nhập Heat No. hoặc số lô trước khi ghi sổ';
    end if;
    -- Kiểm sơ bộ trên bản sao; ERPNext sẽ kiểm lại lần cuối khi submit.
    if d.doc_type in ('issue','transfer') then
      select coalesce(sum(qty),0) into available from stock_ledger where material_id = l.material_id and warehouse_id = d.from_warehouse_id;
      if available < l.qty then raise exception 'Insufficient stock'; end if;
    end if;
  end loop;
  update stock_docs set status = 'posting', erp_error = null, updated_at = clock_timestamp() where id = p_doc;
  perform erp_enqueue('stock_doc', p_doc);
end $$;
revoke all on function post_stock_doc(uuid) from public, anon;
grant execute on function post_stock_doc(uuid) to authenticated;

create or replace function close_stocktake(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s stocktakes;
begin
  select * into s from stocktakes where id = p_id for update;
  if not found then raise exception 'Stocktake not found'; end if;
  if auth.uid() is null or not (has_perm('warehouse.count','approve') or has_perm('warehouse.count','edit')) then raise exception 'Stocktake closure denied'; end if;
  if s.status in ('closed','posting') then return; end if;
  if s.status not in ('draft','counting') then raise exception 'Stocktake is not open'; end if;
  perform 1 from stocktake_lines where stocktake_id = p_id order by id for update;
  if not found then raise exception 'Stocktake has no lines'; end if;
  if exists (select 1 from stocktake_lines where stocktake_id = p_id and (counted_qty is null or counted_qty < 0 or system_qty < 0)) then
    raise exception 'Every line requires a nonnegative count';
  end if;
  if exists (select 1 from stocktake_lines a join stocktake_lines b on a.stocktake_id = b.stocktake_id and a.material_id = b.material_id and a.id < b.id
             where a.stocktake_id = p_id and (a.bin_id is null or b.bin_id is null or a.bin_id = b.bin_id)) then
    raise exception 'Overlapping stocktake lines';
  end if;
  -- closed_by ghi ngay lúc bấm chốt (trigger stocktake_closer chỉ chạy khi chuyển sang 'closed')
  update stocktakes set status = 'posting', erp_error = null, closed_by = auth.uid() where id = p_id;
  perform erp_enqueue('stocktake', p_id);
end $$;
revoke all on function close_stocktake(uuid) from public, anon;
grant execute on function close_stocktake(uuid) to authenticated;

-- stocktake_closer: giữ người bấm chốt khi bridge chuyển 'posting' → 'closed'
create or replace function stocktake_record_closer() returns trigger language plpgsql as $$
begin
  if new.status = 'closed' and old.status <> 'closed' and auth.uid() is not null then new.closed_by := auth.uid(); end if;
  return new;
end $$;

-- ============ Hàm cho bridge (role alda_bridge chỉ được gọi các hàm này) ============
create function bridge_guard() returns void language plpgsql as $$
begin
  if session_user not in ('alda_bridge','postgres') then raise exception 'bridge only'; end if;
end $$;

-- Lấy việc cần làm (khoá SKIP LOCKED để chạy nhiều worker không đụng nhau)
create function bridge_claim(p_limit int default 20) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  perform bridge_guard();
  with due as (
    select id from integration_outbox
     where status = 'pending' and next_attempt_at <= now()
     order by case entity when 'unit' then 1 when 'category' then 2 when 'warehouse' then 3 when 'partner' then 4
                          when 'material' then 5 when 'product' then 6 when 'project' then 7 when 'bom' then 8 else 9 end, id
     limit p_limit for update skip locked
  ), upd as (
    update integration_outbox o set status = 'processing', attempts = attempts + 1
      from due where o.id = due.id returning o.id, o.entity, o.entity_id, o.attempts
  ) select coalesce(jsonb_agg(to_jsonb(upd) order by id), '[]') into r from upd;
  return r;
end $$;

-- Dữ liệu đầy đủ của một thực thể để dựng chứng từ ERPNext
create function bridge_payload(p_entity text, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  perform bridge_guard();
  case p_entity
  when 'unit' then select to_jsonb(u) into r from units u where id = p_id;
  when 'category' then
    select to_jsonb(c) || jsonb_build_object('parent_erp', (select erp_name from erp_links where entity = 'category' and entity_id = c.parent_id))
      into r from material_categories c where id = p_id;
  when 'warehouse' then select to_jsonb(w) into r from warehouses w where id = p_id;
  when 'partner' then select to_jsonb(p) into r from partners p where id = p_id;
  when 'material' then
    select to_jsonb(m) || jsonb_build_object('unit', u.code, 'category', c.name, 'category_id', c.id)
      into r from materials m left join units u on u.id = m.unit_id left join material_categories c on c.id = m.category_id where m.id = p_id;
  when 'product' then
    select to_jsonb(p) || jsonb_build_object('unit', u.code, 'type', t.name)
      into r from products p left join units u on u.id = p.unit_id left join product_types t on t.id = p.type_id where p.id = p_id;
  when 'project' then
    select to_jsonb(p) || jsonb_build_object('customer_name', c.name, 'product_code', pr.code)
      into r from projects p left join partners c on c.id = p.customer_id left join products pr on pr.id = p.product_id where p.id = p_id;
  when 'bom' then
    select to_jsonb(b) || jsonb_build_object('product_id', pr.id, 'product_code', pr.code,
      'items', coalesce((select jsonb_agg(jsonb_build_object('material_id', i.material_id, 'code', m.code, 'qty', i.qty, 'note', i.note, 'unit', u.code) order by m.code)
                           from bom_items i join materials m on m.id = i.material_id left join units u on u.id = m.unit_id where i.bom_id = b.id), '[]'))
      into r from bom b join products pr on pr.id = b.product_id where b.id = p_id;
  when 'stock_doc' then
    select to_jsonb(d) || jsonb_build_object(
      'partner', (select jsonb_build_object('id', p.id, 'kind', p.kind, 'name', p.name) from partners p where p.id = d.partner_id),
      'project_code', (select code from projects where id = d.project_id),
      'lines', coalesce((select jsonb_agg(to_jsonb(l) || jsonb_build_object('material_code', m.code, 'track_lot', m.track_lot, 'unit', u.code,
                 'unit_cost', (select unit_cost from stock_line_costs c where c.line_id = l.id)) order by l.id)
               from stock_doc_lines l join materials m on m.id = l.material_id left join units u on u.id = m.unit_id where l.doc_id = d.id), '[]'))
      into r from stock_docs d where d.id = p_id;
  when 'stocktake' then
    select to_jsonb(s) || jsonb_build_object(
      'lines', coalesce((select jsonb_agg(to_jsonb(l) || jsonb_build_object('material_code', m.code, 'track_lot', m.track_lot, 'unit', u.code) order by l.id)
               from stocktake_lines l join materials m on m.id = l.material_id left join units u on u.id = m.unit_id where l.stocktake_id = s.id), '[]'))
      into r from stocktakes s where s.id = p_id;
  else raise exception 'unknown entity %', p_entity;
  end case;
  return r;
end $$;

create function bridge_link(p_entity text, p_id uuid, p_doctype text, p_name text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform bridge_guard();
  insert into erp_links(entity, entity_id, erp_doctype, erp_name) values (p_entity, p_id, p_doctype, p_name)
  on conflict (entity, entity_id) do update set erp_doctype = excluded.erp_doctype, erp_name = excluded.erp_name, synced_at = now();
end $$;

create function bridge_links(p_entity text) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(entity_id, erp_name), '{}') from erp_links where entity = p_entity and (select true from (select bridge_guard()) g);
$$;

create function bridge_done(p_outbox bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform bridge_guard();
  update integration_outbox set status = 'done', done_at = now(), last_error = null where id = p_outbox;
end $$;

-- Lỗi tạm thời (ERPNext tắt, mạng…): thử lại sau, tăng dần
create function bridge_retry(p_outbox bigint, p_error text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform bridge_guard();
  update integration_outbox set status = 'pending', last_error = left(p_error, 2000),
    next_attempt_at = now() + make_interval(secs => least(600, 5 * power(2, least(attempts, 7))))
   where id = p_outbox
     and not exists (select 1 from integration_outbox o2 where o2.entity = integration_outbox.entity
                       and o2.entity_id = integration_outbox.entity_id and o2.status = 'pending' and o2.id <> p_outbox);
  update integration_outbox set status = 'done', done_at = now(), last_error = 'gộp vào lượt mới: ' || left(p_error, 1900)
   where id = p_outbox and status = 'processing';
end $$;

-- Lỗi nghiệp vụ (ERPNext từ chối): không thử lại; phiếu kho quay về nháp kèm lý do
create function bridge_failed(p_outbox bigint, p_error text) returns void
language plpgsql security definer set search_path = public as $$
declare o integration_outbox;
begin
  perform bridge_guard();
  update integration_outbox set status = 'failed', done_at = now(), last_error = left(p_error, 2000) where id = p_outbox returning * into o;
  if o.entity = 'stock_doc' then
    update stock_docs set status = 'draft', erp_error = left(p_error, 1000), updated_at = clock_timestamp() where id = o.entity_id and status = 'posting';
  elsif o.entity = 'stocktake' then
    update stocktakes set status = 'counting', erp_error = left(p_error, 1000) where id = o.entity_id and status = 'posting';
  end if;
end $$;

-- ERPNext đã submit chứng từ kho: ghi liên kết phiếu + từng dòng
create function bridge_stock_posted(p_outbox bigint, p_entity text, p_id uuid, p_doctype text, p_name text, p_lines jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare x jsonb;
begin
  perform bridge_guard();
  perform bridge_link(p_entity, p_id, p_doctype, p_name);
  for x in select value from jsonb_array_elements(coalesce(p_lines, '[]')) loop
    perform bridge_link(case when p_entity = 'stocktake' then 'stocktake_line' else 'stock_doc_line' end, (x->>'line_id')::uuid, x->>'doctype', x->>'name');
  end loop;
  if p_entity = 'stock_doc' then
    update stock_docs set status = 'posted', posted_at = now(), erp_doctype = p_doctype, erp_name = p_name, erp_error = null,
                          updated_at = clock_timestamp() where id = p_id;
  else
    update stocktakes set status = 'closed', closed_at = now(), erp_doctype = p_doctype, erp_name = p_name, erp_error = null where id = p_id;
  end if;
  perform bridge_done(p_outbox);
end $$;

-- Chép Stock Ledger Entry ERPNext về stock_ledger (idempotent theo erp_sle)
create function bridge_apply_sle(p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare x jsonb; mat uuid; wh uuid; line uuid; doc uuid; proj uuid; src text; ins int := 0; upd int := 0; skip int := 0; lid bigint;
  dl stock_doc_lines; sl stocktake_lines;
begin
  perform bridge_guard();
  for x in select value from jsonb_array_elements(p_rows) loop
    select id into lid from stock_ledger where erp_sle = x->>'name';
    if lid is not null then
      -- Đã chép: ERPNext có thể tính lại giá vốn (repost khi sửa/huỷ chứng từ ngược ngày) → cập nhật giá trị
      update stock_ledger_costs set unit_cost = greatest(0, coalesce((x->>'valuation_rate')::numeric, 0)),
             value = coalesce((x->>'stock_value_difference')::numeric, 0) where ledger_id = lid;
      upd := upd + 1;
      continue;
    end if;
    select entity_id into mat from erp_links where entity = 'material' and erp_doctype = 'Item' and erp_name = x->>'item_code';
    select entity_id into wh  from erp_links where entity = 'warehouse' and erp_doctype = 'Warehouse' and erp_name = x->>'warehouse';
    if mat is null or wh is null then skip := skip + 1; continue; end if;   -- thành phẩm / kho ngoài repo: chỉ có trong ERPNext
    select entity_id into line from erp_links where entity in ('stock_doc_line','stocktake_line') and erp_name = x->>'voucher_detail_no'
      and erp_doctype in ('Stock Entry Detail','Purchase Receipt Item') limit 1;
    select entity_id into doc from erp_links where entity = 'stock_doc' and erp_name = x->>'voucher_no' limit 1;
    select entity_id into proj from erp_links where entity = 'project' and erp_doctype = 'Project' and erp_name = x->>'project';
    dl := null; sl := null;
    if doc is not null then select * into dl from stock_doc_lines where id = line; end if;
    if doc is null and line is not null then select * into sl from stocktake_lines where id = line; end if;
    src := case
      when doc is not null then (select doc_type from stock_docs where id = doc)
      when sl.id is not null or x->>'voucher_type' = 'Stock Reconciliation' then 'stocktake'
      when x->>'voucher_type' in ('Purchase Receipt','Purchase Invoice') then 'receipt'
      when x->>'voucher_type' in ('Delivery Note','Sales Invoice') then 'issue'
      when x->>'purpose' = 'Material Transfer' then 'transfer'
      when (x->>'actual_qty')::numeric > 0 then 'receipt' else 'issue' end;
    insert into stock_ledger(at, doc_id, doc_line_id, source, material_id, warehouse_id, bin_id, qty, lot_no, serial_no, heat_no,
                             erp_sle, erp_voucher_type, erp_voucher_no, project_id)
    values (coalesce((x->>'posting_datetime')::timestamp at time zone 'Asia/Ho_Chi_Minh', now()), doc, dl.id, src, mat, wh,
            case when (x->>'actual_qty')::numeric < 0 then coalesce(dl.from_bin_id, sl.bin_id) else coalesce(dl.to_bin_id, sl.bin_id) end,
            (x->>'actual_qty')::numeric,
            coalesce(dl.lot_no, nullif(x->>'lot_no','')), coalesce(dl.serial_no, nullif(x->>'serial_no','')), coalesce(dl.heat_no, nullif(x->>'heat_no','')),
            x->>'name', x->>'voucher_type', x->>'voucher_no', coalesce(proj, (select project_id from stock_docs where id = doc)))
    returning id into lid;
    insert into stock_ledger_costs(ledger_id, unit_cost, value)
    values (lid, greatest(0, coalesce((x->>'valuation_rate')::numeric, 0)), coalesce((x->>'stock_value_difference')::numeric, 0));
    ins := ins + 1;
  end loop;
  return jsonb_build_object('inserted', ins, 'updated', upd, 'skipped', skip);
end $$;

-- Chép BOM đã duyệt từ ERPNext (bảng exploded = vật tư lá)
create function bridge_apply_bom(p_bom jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare prod uuid; b uuid; x jsonb; mat uuid; missing text[] := '{}'; active boolean;
begin
  perform bridge_guard();
  select entity_id into prod from erp_links where entity = 'product' and erp_doctype = 'Item' and erp_name = p_bom->>'item';
  if prod is null then return jsonb_build_object('skipped', 'product not linked: ' || (p_bom->>'item')); end if;
  active := coalesce((p_bom->>'is_active')::boolean, false) and coalesce((p_bom->>'is_default')::boolean, false) and (p_bom->>'docstatus')::int = 1;
  -- BOM cũ của repo đã đẩy sang ERPNext (custom_supabase_id) → nhận lại đúng dòng đó
  select id into b from bom where erp_name = p_bom->>'name'
     or (erp_name is null and id::text = nullif(p_bom->>'custom_supabase_id','')) limit 1;
  if active then  -- chỉ 1 BOM hiệu lực cho mỗi thành phẩm
    update bom set is_active = false where product_id = prod and id is distinct from b and is_active;
  end if;
  if b is null then
    insert into bom(product_id, version, is_active, note, erp_name, erp_status, erp_synced_at)
    values (prod, p_bom->>'name', active, 'ERPNext ' || (p_bom->>'name'), p_bom->>'name', p_bom->>'status', now()) returning id into b;
  else
    update bom set version = p_bom->>'name', is_active = active, erp_name = p_bom->>'name', erp_status = p_bom->>'status', erp_synced_at = now() where id = b;
  end if;
  delete from bom_items where bom_id = b;
  for x in select value from jsonb_array_elements(coalesce(p_bom->'exploded_items', '[]')) loop
    select entity_id into mat from erp_links where entity = 'material' and erp_doctype = 'Item' and erp_name = x->>'item_code';
    if mat is null then missing := missing || (x->>'item_code'); continue; end if;
    insert into bom_items(bom_id, material_id, qty, note)
    values (b, mat, (x->>'stock_qty')::numeric / greatest(coalesce((p_bom->>'quantity')::numeric, 1), 0.000001), 'ERPNext');
  end loop;
  perform bridge_link('bom', b, 'BOM', p_bom->>'name');
  return jsonb_build_object('bom_id', b, 'active', active, 'missing_items', missing);
end $$;

create function bridge_get_state(p_key text) returns text
language sql stable security definer set search_path = public as $$
  select value from bridge_state where key = p_key and (select true from (select bridge_guard()) g);
$$;
create function bridge_set_state(p_key text, p_value text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform bridge_guard();
  insert into bridge_state(key, value) values (p_key, p_value) on conflict (key) do update set value = excluded.value, updated_at = now();
end $$;

-- Đối soát: tồn theo bản sao, để bridge so với ERPNext Bin
create function bridge_balances() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('item_code', li.erp_name, 'warehouse', lw.erp_name, 'qty', t.qty)), '[]')
  from (select material_id, warehouse_id, sum(qty) qty from stock_ledger group by 1, 2) t
  join erp_links li on li.entity = 'material' and li.entity_id = t.material_id
  join erp_links lw on lw.entity = 'warehouse' and lw.entity_id = t.warehouse_id
  where (select true from (select bridge_guard()) g);
$$;

-- Đẩy toàn bộ danh mục hiện có sang ERPNext (chạy 1 lần khi bật cầu nối)
create function bridge_enqueue_all() returns jsonb
language plpgsql security definer set search_path = public as $$
declare n int := 0;
begin
  perform bridge_guard();
  perform erp_enqueue('unit', id) from units;                  get diagnostics n = row_count;
  perform erp_enqueue('category', id) from material_categories;
  perform erp_enqueue('warehouse', id) from warehouses;
  perform erp_enqueue('partner', id) from partners;
  perform erp_enqueue('material', id) from materials;
  perform erp_enqueue('product', id) from products;
  perform erp_enqueue('project', id) from projects;
  perform erp_enqueue('bom', id) from bom where erp_name is null;
  return (select jsonb_object_agg(entity, c) from (select entity, count(*) c from integration_outbox where status = 'pending' group by entity) s);
end $$;

-- Màn hình theo dõi: tình trạng đồng bộ (cho kho/quản trị)
create function erp_sync_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not (is_admin() or has_perm('warehouse','view')) then raise exception 'Access denied'; end if;
  return jsonb_build_object(
    'pending', (select count(*) from integration_outbox where status in ('pending','processing')),
    'failed_24h', (select count(*) from integration_outbox where status = 'failed' and done_at > now() - interval '1 day'),
    'last_sle', (select max(at) from stock_ledger where erp_sle is not null),
    'heartbeat', (select updated_at from bridge_state where key = 'heartbeat'),
    'recent_errors', (select coalesce(jsonb_agg(jsonb_build_object('entity', entity, 'id', entity_id, 'error', last_error, 'at', coalesce(done_at, created_at)) order by id desc), '[]')
                        from (select * from integration_outbox where last_error is not null order by id desc limit 10) e));
end $$;
revoke all on function erp_sync_overview() from public, anon;
grant execute on function erp_sync_overview() to authenticated;

do $$
declare f text;
begin
  foreach f in array array['bridge_guard()','bridge_claim(int)','bridge_payload(text,uuid)','bridge_link(text,uuid,text,text)','bridge_links(text)',
    'bridge_done(bigint)','bridge_retry(bigint,text)','bridge_failed(bigint,text)','bridge_stock_posted(bigint,text,uuid,text,text,jsonb)',
    'bridge_apply_sle(jsonb)','bridge_apply_bom(jsonb)','bridge_get_state(text)','bridge_set_state(text,text)','bridge_balances()','bridge_enqueue_all()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;
