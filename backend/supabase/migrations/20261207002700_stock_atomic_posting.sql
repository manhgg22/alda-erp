alter table stock_docs add column updated_at timestamptz not null default now();

create function stock_draft_editable(p_id uuid) returns boolean
language sql stable security definer set search_path=public as $$
  select auth.uid() is not null and exists(select 1 from stock_docs d where id=p_id and status='draft'
    and has_perm('warehouse','edit') and has_perm(case d.doc_type when 'receipt' then 'warehouse.in' when 'issue' then 'warehouse.out' else 'warehouse.transfer' end,'edit'));
$$;
revoke all on function stock_draft_editable(uuid) from public,anon;
grant execute on function stock_draft_editable(uuid) to authenticated;

create function save_stock_draft(p_id uuid,p_head jsonb,p_lines jsonb,p_expected_updated_at timestamptz default null) returns jsonb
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
    if has_perm('prices','view') then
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

create or replace function post_stock_doc(p_doc uuid) returns void
language plpgsql security definer set search_path=public as $$
declare d stock_docs; l stock_doc_lines; available numeric; pair record; module text;
begin
  select * into d from stock_docs where id=p_doc for update;
  if not found then raise exception 'Stock document not found'; end if;
  module:=case d.doc_type when 'receipt' then 'warehouse.in' when 'issue' then 'warehouse.out' else 'warehouse.transfer' end;
  if auth.uid() is null or not has_perm(module,'edit') or not(has_perm('warehouse','edit') or has_perm('warehouse','approve')) then raise exception 'Stock posting denied'; end if;
  if d.status='posted' then return; end if;
  if d.status<>'draft' then raise exception 'Stock document is not a draft'; end if;
  perform 1 from stock_doc_lines where doc_id=p_doc order by id for update;
  if not found then raise exception 'Stock document has no lines'; end if;
  if d.doc_type<>'receipt' and d.from_warehouse_id is null or d.doc_type<>'issue' and d.to_warehouse_id is null then raise exception 'Warehouse required'; end if;
  if d.doc_type='transfer' and d.from_warehouse_id=d.to_warehouse_id then raise exception 'Choose different warehouses'; end if;
  for pair in select distinct x.material_id,w.id warehouse_id from stock_doc_lines x cross join lateral
    (select d.from_warehouse_id id union select d.to_warehouse_id) w where x.doc_id=p_doc and w.id is not null order by x.material_id,w.id loop
    perform pg_advisory_xact_lock(hashtextextended(pair.material_id::text||':'||pair.warehouse_id::text,26));
  end loop;
  for l in select * from stock_doc_lines where doc_id=p_doc order by id loop
    if l.from_bin_id is not null and not exists(select 1 from bin_locations where id=l.from_bin_id and warehouse_id=d.from_warehouse_id)
      or l.to_bin_id is not null and not exists(select 1 from bin_locations where id=l.to_bin_id and warehouse_id=d.to_warehouse_id) then raise exception 'Bin belongs to another warehouse'; end if;
    if d.doc_type in ('issue','transfer') then
      select coalesce(sum(qty),0) into available from stock_ledger where material_id=l.material_id and warehouse_id=d.from_warehouse_id;
      if available<l.qty then raise exception 'Insufficient stock'; end if;
      if l.from_bin_id is not null or nullif(l.lot_no,'') is not null or nullif(l.serial_no,'') is not null or nullif(l.heat_no,'') is not null then
        select coalesce(sum(qty),0) into available from stock_ledger where material_id=l.material_id and warehouse_id=d.from_warehouse_id
          and (l.from_bin_id is null or bin_id=l.from_bin_id) and (nullif(l.lot_no,'') is null or lot_no=l.lot_no)
          and (nullif(l.serial_no,'') is null or serial_no=l.serial_no) and (nullif(l.heat_no,'') is null or heat_no=l.heat_no);
        if available<l.qty then raise exception 'Insufficient stock for selected bin or lot'; end if;
      end if;
      insert into stock_ledger(doc_id,doc_line_id,source,material_id,warehouse_id,bin_id,qty,lot_no,serial_no,heat_no)
        values(d.id,l.id,d.doc_type,l.material_id,d.from_warehouse_id,l.from_bin_id,-l.qty,l.lot_no,l.serial_no,l.heat_no);
    end if;
    if d.doc_type in ('receipt','transfer') then
      insert into stock_ledger(doc_id,doc_line_id,source,material_id,warehouse_id,bin_id,qty,lot_no,serial_no,heat_no)
        values(d.id,l.id,d.doc_type,l.material_id,d.to_warehouse_id,l.to_bin_id,l.qty,l.lot_no,l.serial_no,l.heat_no);
    end if;
  end loop;
  update stock_docs set status='posted',posted_at=now(),updated_at=clock_timestamp() where id=p_doc;
end $$;
revoke all on function post_stock_doc(uuid) from public,anon;
grant execute on function post_stock_doc(uuid) to authenticated;

create function protect_stock_document() returns trigger language plpgsql as $$
begin
  if current_user in ('anon','authenticated') then
    if tg_op='INSERT' then
      if new.status<>'draft' or new.created_by is distinct from auth.uid() or new.posted_at is not null then raise exception 'Use stock workflow'; end if;
    elsif old.status<>'draft' or new.status is distinct from old.status or new.doc_type<>old.doc_type
      or new.created_by is distinct from old.created_by or new.posted_at is distinct from old.posted_at then raise exception 'Use stock workflow'; end if;
    new.updated_at:=clock_timestamp();
  end if;
  return new;
end $$;
create trigger stock_document_guard before insert or update on stock_docs for each row execute function protect_stock_document();
drop policy stock_doc_lines_ins on stock_doc_lines;
drop policy stock_doc_lines_upd on stock_doc_lines;
drop policy stock_doc_lines_del on stock_doc_lines;
create policy stock_doc_lines_ins on stock_doc_lines for insert to authenticated with check(stock_draft_editable(doc_id));
create policy stock_doc_lines_upd on stock_doc_lines for update to authenticated using(stock_draft_editable(doc_id)) with check(stock_draft_editable(doc_id));
create policy stock_doc_lines_del on stock_doc_lines for delete to authenticated using(stock_draft_editable(doc_id));
