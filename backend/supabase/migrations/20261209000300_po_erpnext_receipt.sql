-- 0046 — PO repo → Purchase Order ERPNext; NHẬP KHO THEO PO → Purchase Receipt liên kết PO
--
--  * PO chuyển 'sent' (đã gửi NCC) → bridge tạo + submit Purchase Order ERPNext (giá, VAT từng dòng).
--    PO 'cancelled' → huỷ PO ERPNext; 'closed' → đóng PO ERPNext.
--  * Phiếu nhập chọn PO: dòng phiếu mang po_line_id. Thủ kho KHÔNG cần (và không được) thấy giá:
--    giá lấy từ PO khi bridge tạo Purchase Receipt (purchase_order / purchase_order_item).
--  * Khi ERPNext nhận phiếu: cộng po_lines.received_qty, pr_lines.received_qty, PO → partial / received.
--  * Kế toán lập Purchase Invoice từ Purchase Receipt ngay trong ERPNext (3 chứng từ khớp nhau: PO–PR–PI).

alter table integration_outbox drop constraint integration_outbox_entity_check;
alter table integration_outbox add constraint integration_outbox_entity_check check (entity in
  ('unit','category','warehouse','partner','material','product','project','bom','purchase_order','stock_doc','stocktake'));

alter table stock_doc_lines add column po_line_id uuid references po_lines(id);
create index stock_doc_lines_po_line_idx on stock_doc_lines(po_line_id) where po_line_id is not null;
alter table purchase_orders add column erp_name text, add column erp_error text;

-- Xem PO: thêm trạng thái ERPNext (thêm cột cuối, giữ nguyên các cột cũ)
create or replace view purchase_orders_v as
select p.id,p.code,p.supplier_id,p.quotation_id,p.warehouse_id,p.order_date,p.expected_date,p.status,p.note,
  p.created_by,p.approved_by,p.created_at,p.submitted_at,p.approved_at,p.payment_terms,p.delivery_address,p.updated_at,
  case when has_perm('prices','view') then p.total end as total,s.name as supplier_name,w.name as warehouse_name,
  coalesce((select round(100*sum(least(l.received_qty,l.qty))/nullif(sum(l.qty),0)) from po_lines l where l.po_id=p.id),0) as progress_pct,
  p.erp_name, p.erp_error
from purchase_orders p join partners s on s.id=p.supplier_id left join warehouses w on w.id=p.warehouse_id
where auth.uid() is not null and has_perm('purchasing','view');

-- PO đổi trạng thái → đồng bộ ERPNext
create function po_erp_sync() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status and new.status in ('sent','cancelled','closed') then
    perform erp_enqueue('purchase_order', new.id);
  end if;
  return new;
end $$;
create trigger po_erp_sync after update of status on purchase_orders for each row execute function po_erp_sync();

-- PO đang chờ nhận hàng + dòng còn thiếu (KHÔNG có giá) — cho màn Nhập kho
create function po_receivable(p_po uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not (has_perm('warehouse.in','create') or has_perm('purchasing','view')) then raise exception 'Access denied'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', p.id, 'code', p.code, 'supplier_id', p.supplier_id, 'supplier_name', s.name, 'warehouse_id', p.warehouse_id,
      'expected_date', p.expected_date, 'status', p.status, 'erp_name', p.erp_name,
      'lines', (select coalesce(jsonb_agg(jsonb_build_object(
          'po_line_id', l.id, 'material_id', l.material_id, 'code', m.code, 'name', coalesce(m.name, l.description),
          'unit', coalesce(u.code, l.unit), 'track_lot', m.track_lot, 'qty', l.qty, 'received_qty', l.received_qty,
          'remaining', greatest(0, l.qty - l.received_qty)) order by l.position, l.id), '[]')
        from po_lines l left join materials m on m.id = l.material_id left join units u on u.id = m.unit_id
        where l.po_id = p.id and l.material_id is not null)) order by p.expected_date nulls last, p.code)
    from purchase_orders p join partners s on s.id = p.supplier_id
    where p.status in ('sent','partial') and (p_po is null or p.id = p_po)), '[]');
end $$;
revoke all on function po_receivable(uuid) from public, anon;
grant execute on function po_receivable(uuid) to authenticated;

-- Lưu nháp phiếu kho: thêm PO (chỉ phiếu nhập) + po_line_id từng dòng
create or replace function save_stock_draft(p_id uuid,p_head jsonb,p_lines jsonb,p_expected_updated_at timestamptz default null) returns jsonb
language plpgsql security definer set search_path=public as $$
declare d stock_docs; item jsonb; lid uuid; ids uuid[]:='{}'; kind text:=p_head->>'doc_type'; module text; is_new boolean;
  po purchase_orders; pol uuid; partner uuid := nullif(p_head->>'partner_id','')::uuid;
begin
  if auth.uid() is null or kind not in ('receipt','issue','transfer') or jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'Invalid stock draft'; end if;
  module:=case kind when 'receipt' then 'warehouse.in' when 'issue' then 'warehouse.out' else 'warehouse.transfer' end;
  perform pg_advisory_xact_lock(hashtextextended('stock-draft:'||p_id,27));
  select * into d from stock_docs where id=p_id for update; is_new:=not found;
  if is_new then
    if not has_perm('warehouse','create') or not has_perm(module,'create') then raise exception 'Stock creation denied'; end if;
    insert into stock_docs(id,doc_type) values(p_id,kind) returning * into d;
  else
    if not stock_draft_editable(p_id) or d.doc_type<>kind then raise exception 'Stock draft edit denied'; end if;
    if p_expected_updated_at is null or p_expected_updated_at<>d.updated_at then raise exception 'Document changed in another session. Reload before saving.'; end if;
  end if;
  if kind<>'receipt' and nullif(p_head->>'from_warehouse_id','') is null or kind<>'issue' and nullif(p_head->>'to_warehouse_id','') is null then raise exception 'Warehouse required'; end if;
  if kind='transfer' and p_head->>'from_warehouse_id'=p_head->>'to_warehouse_id' then raise exception 'Choose different warehouses'; end if;
  if nullif(p_head->>'po_id','') is not null then
    if kind<>'receipt' then raise exception 'Chỉ phiếu nhập mới chọn được PO'; end if;
    select * into po from purchase_orders where id=(p_head->>'po_id')::uuid;
    if not found or po.status not in ('sent','partial') then raise exception 'PO không ở trạng thái chờ nhận hàng'; end if;
    partner := po.supplier_id;   -- bên giao = NCC của PO
  end if;
  for item in select value from jsonb_array_elements(p_lines) loop
    lid:=coalesce(nullif(item->>'id','')::uuid,gen_random_uuid());
    if lid=any(ids) or exists(select 1 from stock_doc_lines where id=lid and doc_id<>p_id) then raise exception 'Invalid stock line identifier'; end if;
    ids:=array_append(ids,lid);
    if nullif(item->>'material_id','') is null or coalesce((item->>'qty')::numeric,0)<=0 then raise exception 'Material and positive quantity required'; end if;
    if item->>'unit_cost' is not null and not has_perm('prices','view') then raise exception 'Price access denied'; end if;
    pol := nullif(item->>'po_line_id','')::uuid;
    if pol is not null and (po.id is null or not exists(select 1 from po_lines where id=pol and po_id=po.id and material_id=(item->>'material_id')::uuid)) then
      raise exception 'Dòng không thuộc PO đã chọn hoặc sai vật tư';
    end if;
    insert into stock_doc_lines(id,doc_id,material_id,qty,lot_no,serial_no,heat_no,from_bin_id,to_bin_id,note,po_line_id)
      values(lid,p_id,(item->>'material_id')::uuid,(item->>'qty')::numeric,item->>'lot_no',item->>'serial_no',item->>'heat_no',
        nullif(item->>'from_bin_id','')::uuid,nullif(item->>'to_bin_id','')::uuid,item->>'note',pol)
      on conflict(id) do update set material_id=excluded.material_id,qty=excluded.qty,lot_no=excluded.lot_no,serial_no=excluded.serial_no,heat_no=excluded.heat_no,
        from_bin_id=excluded.from_bin_id,to_bin_id=excluded.to_bin_id,note=excluded.note,po_line_id=excluded.po_line_id;
    if has_perm('prices','view') and item ? 'unit_cost' and pol is null then
      insert into stock_line_costs values(lid,coalesce((item->>'unit_cost')::numeric,0)) on conflict(line_id) do update set unit_cost=excluded.unit_cost;
    end if;
  end loop;
  delete from stock_doc_lines where doc_id=p_id and not(id=any(ids));
  update stock_docs set doc_date=coalesce((p_head->>'doc_date')::date,(now() at time zone 'Asia/Ho_Chi_Minh')::date),
    from_warehouse_id=nullif(p_head->>'from_warehouse_id','')::uuid,to_warehouse_id=nullif(p_head->>'to_warehouse_id','')::uuid,
    partner_id=partner,project_id=nullif(p_head->>'project_id','')::uuid,po_id=po.id,
    reason=p_head->>'reason',giver_name=p_head->>'giver_name',receiver_name=p_head->>'receiver_name',note=p_head->>'note',updated_at=clock_timestamp()
    where id=p_id returning * into d;
  return to_jsonb(d);
end $$;
revoke all on function save_stock_draft(uuid,jsonb,jsonb,timestamptz) from public,anon;
grant execute on function save_stock_draft(uuid,jsonb,jsonb,timestamptz) to authenticated;

-- Ghi sổ: thêm kiểm "không nhập vượt PO" trước khi gửi ERPNext
create or replace function stock_doc_po_guard() returns trigger language plpgsql security definer set search_path = public as $$
declare over record;
begin
  if new.status = 'posting' and old.status is distinct from 'posting' and new.po_id is not null then
    select l.po_line_id, m.code, sum(l.qty) qty, max(p.qty - p.received_qty) remaining into over
      from stock_doc_lines l join po_lines p on p.id = l.po_line_id join materials m on m.id = l.material_id
      where l.doc_id = new.id group by l.po_line_id, m.code having sum(l.qty) > max(p.qty - p.received_qty) limit 1;
    if found then raise exception 'Nhập vượt PO: % nhập %, PO còn %', over.code, over.qty, over.remaining; end if;
    if exists (select 1 from purchase_orders where id = new.po_id and status not in ('sent','partial')) then
      raise exception 'PO không ở trạng thái chờ nhận hàng';
    end if;
  end if;
  return new;
end $$;
create trigger stock_doc_po_guard before update of status on stock_docs for each row execute function stock_doc_po_guard();

-- ============ Hàm cho bridge ============
create or replace function bridge_payload(p_entity text, p_id uuid) returns jsonb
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
  when 'purchase_order' then
    select to_jsonb(p) || jsonb_build_object(
      'supplier_name', s.name,
      'lines', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'material_id', l.material_id, 'description', coalesce(m.name, l.description),
                 'qty', l.qty, 'unit', coalesce(u.code, l.unit), 'unit_price', l.unit_price, 'tax_rate', l.tax_rate, 'note', l.note,
                 'project_id', (select a.project_id from pr_line_allocations a where a.pr_line_id = l.pr_line_id order by a.qty desc limit 1))
                 order by l.position, l.id)
               from po_lines l left join materials m on m.id = l.material_id left join units u on u.id = m.unit_id where l.po_id = p.id), '[]'))
      into r from purchase_orders p join partners s on s.id = p.supplier_id where p.id = p_id;
  when 'stock_doc' then
    select to_jsonb(d) || jsonb_build_object(
      'partner', (select jsonb_build_object('id', p.id, 'kind', p.kind, 'name', p.name) from partners p where p.id = d.partner_id),
      'project_code', (select code from projects where id = d.project_id),
      'po_erp', (select erp_name from erp_links where entity = 'purchase_order' and entity_id = d.po_id),
      'lines', coalesce((select jsonb_agg(to_jsonb(l) || jsonb_build_object('material_code', m.code, 'track_lot', m.track_lot, 'unit', u.code,
                 'unit_cost', (select unit_cost from stock_line_costs c where c.line_id = l.id),
                 'po_line_erp', (select erp_name from erp_links where entity = 'po_line' and entity_id = l.po_line_id),
                 'po_unit_price', (select unit_price from po_lines where id = l.po_line_id)) order by l.id)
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

-- PO đã có trên ERPNext: ghi tên PO + từng dòng
create function bridge_po_synced(p_po uuid, p_name text, p_lines jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare x jsonb;
begin
  perform bridge_guard();
  perform bridge_link('purchase_order', p_po, 'Purchase Order', p_name);
  for x in select value from jsonb_array_elements(coalesce(p_lines, '[]')) loop
    perform bridge_link('po_line', (x->>'line_id')::uuid, 'Purchase Order Item', x->>'name');
  end loop;
  update purchase_orders set erp_name = p_name, erp_error = null where id = p_po;
end $$;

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
  end if;
end $$;

-- ERPNext nhận phiếu: như cũ + cập nhật số đã nhận của PO/PR (chỉ một lần — khi phiếu còn 'posting')
create or replace function bridge_stock_posted(p_outbox bigint, p_entity text, p_id uuid, p_doctype text, p_name text, p_lines jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare x jsonb; st text; d stock_docs; pl record;
begin
  perform bridge_guard();
  perform bridge_link(p_entity, p_id, p_doctype, p_name);
  for x in select value from jsonb_array_elements(coalesce(p_lines, '[]')) loop
    perform bridge_link(case when p_entity = 'stocktake' then 'stocktake_line' else 'stock_doc_line' end, (x->>'line_id')::uuid, x->>'doctype', x->>'name');
  end loop;
  if p_entity = 'stock_doc' then
    select * into d from stock_docs where id = p_id for update;
    if d.status = 'posting' and d.po_id is not null then
      for pl in select l.po_line_id, sum(l.qty) qty from stock_doc_lines l where l.doc_id = p_id and l.po_line_id is not null group by 1 loop
        update po_lines set received_qty = received_qty + pl.qty where id = pl.po_line_id;
      end loop;
      update pr_lines r set received_qty = s.qty
        from (select pr_line_id, sum(received_qty) qty from po_lines where pr_line_id in
               (select pr_line_id from po_lines where id in (select po_line_id from stock_doc_lines where doc_id = p_id)) group by 1) s
        where r.id = s.pr_line_id;
      update purchase_orders set status = case when not exists (select 1 from po_lines where po_id = d.po_id and received_qty < qty)
                                               then 'received' else 'partial' end, updated_at = clock_timestamp()
        where id = d.po_id and status in ('sent','partial');
    end if;
    update stock_docs set status = 'posted', posted_at = now(), erp_doctype = p_doctype, erp_name = p_name, erp_error = null,
                          updated_at = clock_timestamp() where id = p_id;
  else
    update stocktakes set status = 'closed', closed_at = now(), erp_doctype = p_doctype, erp_name = p_name, erp_error = null where id = p_id;
  end if;
  perform bridge_done(p_outbox);
end $$;

-- Thử lại việc đồng bộ đã lỗi (danh mục, PO). Phiếu kho/kiểm kê thì người dùng sửa rồi bấm Ghi sổ lại.
create or replace function bridge_requeue_failed(p_entity text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare n int := 0; r record;
begin
  perform bridge_guard();
  for r in select distinct o.entity, o.entity_id from integration_outbox o
            where o.status = 'failed' and (p_entity is null or o.entity = p_entity)
              and o.entity not in ('stock_doc','stocktake')
              and not exists (select 1 from integration_outbox x where x.entity = o.entity and x.entity_id = o.entity_id and x.id > o.id and x.status in ('done','pending','processing')) loop
    perform erp_enqueue(r.entity, r.entity_id); n := n + 1;
  end loop;
  return jsonb_build_object('requeued', n);
end $$;
revoke all on function bridge_requeue_failed(text) from public, anon, authenticated;

revoke all on function bridge_po_synced(uuid, text, jsonb) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'alda_bridge') then
    grant execute on function bridge_po_synced(uuid, text, jsonb) to alda_bridge;
    grant execute on function bridge_requeue_failed(text) to alda_bridge;
  end if;
end $$;
