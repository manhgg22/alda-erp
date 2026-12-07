create or replace function save_stock_draft(p_id uuid,p_head jsonb,p_lines jsonb,p_expected_updated_at timestamptz default null) returns jsonb
language plpgsql security definer set search_path=public as $$
declare d stock_docs; item jsonb; lid uuid; ids uuid[]:='{}'; kind text:=p_head->>'doc_type'; module text; is_new boolean;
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
  for item in select value from jsonb_array_elements(p_lines) loop
    lid:=coalesce(nullif(item->>'id','')::uuid,gen_random_uuid());
    if lid=any(ids) or exists(select 1 from stock_doc_lines where id=lid and doc_id<>p_id) then raise exception 'Invalid stock line identifier'; end if;
    ids:=array_append(ids,lid);
    if nullif(item->>'material_id','') is null or coalesce((item->>'qty')::numeric,0)<=0 then raise exception 'Material and positive quantity required'; end if;
    if item->>'unit_cost' is not null and not has_perm('prices','view') then raise exception 'Price access denied'; end if;
    insert into stock_doc_lines(id,doc_id,material_id,qty,lot_no,serial_no,heat_no,from_bin_id,to_bin_id,note)
      values(lid,p_id,(item->>'material_id')::uuid,(item->>'qty')::numeric,item->>'lot_no',item->>'serial_no',item->>'heat_no',
        nullif(item->>'from_bin_id','')::uuid,nullif(item->>'to_bin_id','')::uuid,item->>'note')
      on conflict(id) do update set material_id=excluded.material_id,qty=excluded.qty,lot_no=excluded.lot_no,serial_no=excluded.serial_no,heat_no=excluded.heat_no,
        from_bin_id=excluded.from_bin_id,to_bin_id=excluded.to_bin_id,note=excluded.note;
    if has_perm('prices','view') and item ? 'unit_cost' then
      insert into stock_line_costs values(lid,coalesce((item->>'unit_cost')::numeric,0)) on conflict(line_id) do update set unit_cost=excluded.unit_cost;
    end if;
  end loop;
  delete from stock_doc_lines where doc_id=p_id and not(id=any(ids));
  update stock_docs set doc_date=coalesce((p_head->>'doc_date')::date,(now() at time zone 'Asia/Ho_Chi_Minh')::date),
    from_warehouse_id=nullif(p_head->>'from_warehouse_id','')::uuid,to_warehouse_id=nullif(p_head->>'to_warehouse_id','')::uuid,
    partner_id=nullif(p_head->>'partner_id','')::uuid,project_id=nullif(p_head->>'project_id','')::uuid,
    reason=p_head->>'reason',giver_name=p_head->>'giver_name',receiver_name=p_head->>'receiver_name',note=p_head->>'note',updated_at=clock_timestamp()
    where id=p_id returning * into d;
  return to_jsonb(d);
end $$;
revoke all on function save_stock_draft(uuid,jsonb,jsonb,timestamptz) from public,anon;
grant execute on function save_stock_draft(uuid,jsonb,jsonb,timestamptz) to authenticated;

drop policy stock_docs_ins on stock_docs;
drop policy stock_docs_upd on stock_docs;
drop policy stock_docs_del on stock_docs;
create policy stock_docs_ins on stock_docs for insert to authenticated with check(
  has_perm('warehouse','create') and has_perm(case doc_type when 'receipt' then 'warehouse.in' when 'issue' then 'warehouse.out' else 'warehouse.transfer' end,'create'));
create policy stock_docs_upd on stock_docs for update to authenticated using(stock_draft_editable(id)) with check(stock_draft_editable(id));
create policy stock_docs_del on stock_docs for delete to authenticated using(status='draft' and has_perm('warehouse','delete')
  and has_perm(case doc_type when 'receipt' then 'warehouse.in' when 'issue' then 'warehouse.out' else 'warehouse.transfer' end,'delete'));

-- Lock the header even for raw line writes, so posting cannot miss a new line.
create function protect_stock_line() returns trigger language plpgsql security invoker set search_path=public as $$
declare d stock_docs; parent uuid;
begin
  parent:=case when tg_op='DELETE' then old.doc_id else new.doc_id end;
  select * into d from stock_docs where id=parent for update;
  if current_user in ('anon','authenticated') then
    if d.id is null or not stock_draft_editable(parent) then raise exception 'Stock draft edit denied'; end if;
    if tg_op='UPDATE' and new.doc_id<>old.doc_id then raise exception 'Cannot move stock lines'; end if;
  end if;
  update stock_docs set updated_at=clock_timestamp() where id=parent;
  return case when tg_op='DELETE' then old else new end;
end $$;
create trigger stock_line_guard before insert or update or delete on stock_doc_lines for each row execute function protect_stock_line();

create function stocktake_editable(p_id uuid) returns boolean language sql stable security definer set search_path=public as $$
  select auth.uid() is not null and has_perm('warehouse.count','edit') and exists(select 1 from stocktakes where id=p_id and status in ('draft','counting'));
$$;
revoke all on function stocktake_editable(uuid) from public,anon;
grant execute on function stocktake_editable(uuid) to authenticated;
drop policy stocktakes_upd on stocktakes;
drop policy stocktakes_del on stocktakes;
create policy stocktakes_upd on stocktakes for update to authenticated using(stocktake_editable(id)) with check(stocktake_editable(id));
create policy stocktakes_del on stocktakes for delete to authenticated using(status in ('draft','counting') and has_perm('warehouse.count','delete'));
drop policy stocktake_lines_ins on stocktake_lines;
drop policy stocktake_lines_upd on stocktake_lines;
drop policy stocktake_lines_del on stocktake_lines;
create policy stocktake_lines_ins on stocktake_lines for insert to authenticated with check(stocktake_editable(stocktake_id));
create policy stocktake_lines_upd on stocktake_lines for update to authenticated using(stocktake_editable(stocktake_id)) with check(stocktake_editable(stocktake_id));
create policy stocktake_lines_del on stocktake_lines for delete to authenticated using(stocktake_editable(stocktake_id));

create function protect_stocktake() returns trigger language plpgsql as $$
begin
  if current_user in ('anon','authenticated') then
    if tg_op='INSERT' then
      if new.status not in ('draft','counting') or new.closed_at is not null or new.created_by is distinct from auth.uid() then raise exception 'Use stocktake workflow'; end if;
    elsif old.status not in ('draft','counting') or new.status='closed' or new.closed_at is distinct from old.closed_at
      or new.created_by is distinct from old.created_by then raise exception 'Use stocktake workflow';
    elsif new.warehouse_id<>old.warehouse_id and exists(select 1 from stocktake_lines where stocktake_id=old.id) then raise exception 'Stocktake already has counted lines'; end if;
  end if;
  return new;
end $$;
create trigger stocktake_guard before insert or update on stocktakes for each row execute function protect_stocktake();

create function protect_stocktake_line() returns trigger language plpgsql security invoker set search_path=public as $$
declare parent uuid;
begin
  parent:=case when tg_op='DELETE' then old.stocktake_id else new.stocktake_id end;
  perform 1 from stocktakes where id=parent for update;
  if current_user in ('anon','authenticated') then
    if not stocktake_editable(parent) then raise exception 'Stocktake edit denied'; end if;
    if tg_op='UPDATE' and new.stocktake_id<>old.stocktake_id then raise exception 'Cannot move stocktake lines'; end if;
  end if;
  if tg_op<>'DELETE' and (new.system_qty<0 or new.counted_qty<0) then raise exception 'Stocktake quantities must be nonnegative'; end if;
  return case when tg_op='DELETE' then old else new end;
end $$;
create trigger stocktake_line_guard before insert or update or delete on stocktake_lines for each row execute function protect_stocktake_line();

create or replace function close_stocktake(p_id uuid) returns void
language plpgsql security definer set search_path=public as $$
declare s stocktakes; l stocktake_lines; m uuid; delta numeric; available numeric;
begin
  select * into s from stocktakes where id=p_id for update;
  if not found then raise exception 'Stocktake not found'; end if;
  if auth.uid() is null or not (has_perm('warehouse.count','approve') or has_perm('warehouse.count','edit')) then raise exception 'Stocktake closure denied'; end if;
  if s.status='closed' then return; end if;
  if s.status not in ('draft','counting') then raise exception 'Stocktake is not open'; end if;
  perform 1 from stocktake_lines where stocktake_id=p_id order by id for update;
  if not found then raise exception 'Stocktake has no lines'; end if;
  if exists(select 1 from stocktake_lines where stocktake_id=p_id and (counted_qty is null or counted_qty<0 or system_qty<0)) then raise exception 'Every line requires a nonnegative count'; end if;
  if exists(select 1 from stocktake_lines a join stocktake_lines b on a.stocktake_id=b.stocktake_id and a.material_id=b.material_id and a.id<b.id
    where a.stocktake_id=p_id and (a.bin_id is null or b.bin_id is null or a.bin_id=b.bin_id)) then raise exception 'Overlapping stocktake lines'; end if;
  for m in select distinct material_id from stocktake_lines where stocktake_id=p_id order by material_id loop
    perform pg_advisory_xact_lock(hashtextextended(m::text||':'||s.warehouse_id::text,26));
  end loop;
  for l in select * from stocktake_lines where stocktake_id=p_id order by id loop
    if l.bin_id is not null and not exists(select 1 from bin_locations where id=l.bin_id and warehouse_id=s.warehouse_id) then raise exception 'Bin belongs to another warehouse'; end if;
    delta:=l.counted_qty-l.system_qty;
    if delta<0 then
      select coalesce(sum(qty),0) into available from stock_ledger where material_id=l.material_id and warehouse_id=s.warehouse_id;
      if available+delta<0 then raise exception 'Stock changed; recount before closing'; end if;
      if l.bin_id is not null then
        select coalesce(sum(qty),0) into available from stock_ledger where material_id=l.material_id and warehouse_id=s.warehouse_id and bin_id=l.bin_id;
        if available+delta<0 then raise exception 'Bin stock changed; recount before closing'; end if;
      end if;
    end if;
    if delta<>0 then
      insert into stock_ledger(source,material_id,warehouse_id,bin_id,qty) values('stocktake',l.material_id,s.warehouse_id,l.bin_id,delta);
    end if;
  end loop;
  update stocktakes set status='closed',closed_at=now() where id=p_id;
end $$;
revoke all on function close_stocktake(uuid) from public,anon;
grant execute on function close_stocktake(uuid) to authenticated;

