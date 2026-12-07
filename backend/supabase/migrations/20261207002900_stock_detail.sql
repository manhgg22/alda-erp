alter table materials add column max_stock numeric;

create function stock_detail(p_material uuid,p_wh uuid default null) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare result jsonb; balances jsonb; lots jsonb; projects_json jsonb; transactions jsonb; ordered numeric;
begin
  if auth.uid() is null or not has_perm('warehouse.stock','view') then raise exception 'Stock access denied'; end if;
  if not exists(select 1 from materials where id=p_material) then raise exception 'Material not found'; end if;
  if p_wh is not null and not exists(select 1 from warehouses where id=p_wh) then raise exception 'Warehouse not found'; end if;
  with balance as (
    select warehouse_id,sum(qty) qty from stock_ledger where material_id=p_material and (p_wh is null or warehouse_id=p_wh) group by warehouse_id
  ), reserved as (
    select warehouse_id,sum(qty) qty from material_reservations where material_id=p_material and released_at is null and (p_wh is null or warehouse_id=p_wh) group by warehouse_id
  ) select coalesce(jsonb_agg(jsonb_build_object('id',w.id,'name',w.name,'qty',coalesce(b.qty,0),'reserved',coalesce(r.qty,0)) order by w.code),'[]') into balances
    from warehouses w left join balance b on b.warehouse_id=w.id left join reserved r on r.warehouse_id=w.id where b.warehouse_id is not null or r.warehouse_id is not null;

  select jsonb_build_object('id',m.id,'code',m.code,'name',m.name,'unit',u.code,'min_stock',m.min_stock,'max_stock',m.max_stock,
    'on_hand',coalesce((select sum((x->>'qty')::numeric) from jsonb_array_elements(balances) x),0),
    'reserved',coalesce((select sum((x->>'reserved')::numeric) from jsonb_array_elements(balances) x),0),
    'pending_out',coalesce((select sum(l.qty) from stock_doc_lines l join stock_docs d on d.id=l.doc_id where l.material_id=p_material
      and d.status='draft' and d.doc_type in ('issue','transfer') and (p_wh is null or d.from_warehouse_id=p_wh)),0),
    'stock_value',case when has_perm('prices','view') then coalesce((select sum(c.value) from stock_ledger l join stock_ledger_costs c on c.ledger_id=l.id
      where l.material_id=p_material and (p_wh is null or l.warehouse_id=p_wh)),0) end) into result
    from materials m left join units u on u.id=m.unit_id where m.id=p_material;
  result:=result||jsonb_build_object('available',(result->>'on_hand')::numeric-(result->>'reserved')::numeric-(result->>'pending_out')::numeric);
  result:=result||jsonb_build_object('stock_status',case when (result->>'available')::numeric<=0 then 'out' when (result->>'available')::numeric<=(result->>'min_stock')::numeric then 'low' else 'ok' end);

  select coalesce(jsonb_agg(to_jsonb(x) order by warehouse,lot_no,serial_no),'[]') into lots from (
    select w.name warehouse,l.lot_no,l.serial_no,l.heat_no,sum(l.qty) qty from stock_ledger l join warehouses w on w.id=l.warehouse_id
      where l.material_id=p_material and (p_wh is null or l.warehouse_id=p_wh)
        and (nullif(l.lot_no,'') is not null or nullif(l.serial_no,'') is not null)
      group by w.id,l.lot_no,l.serial_no,l.heat_no having sum(l.qty)>0
  ) x;
  select coalesce(jsonb_agg(to_jsonb(x) order by code),'[]') into projects_json from (
    select p.id,p.code,p.name,p.status,sum(r.qty) qty from material_reservations r join projects p on p.id=r.project_id
      where r.material_id=p_material and r.released_at is null and (p_wh is null or r.warehouse_id=p_wh) group by p.id
  ) x;
  select coalesce(sum(greatest(0,l.qty-l.received_qty)),0) into ordered from po_lines l join purchase_orders p on p.id=l.po_id
    where l.material_id=p_material and p.status in ('approved','sent','partial') and (p_wh is null or p.warehouse_id=p_wh);
  select coalesce(jsonb_agg(to_jsonb(x) order by at desc,id desc),'[]') into transactions from (
    select l.id,l.at,l.qty,l.source,l.lot_no,l.serial_no,l.heat_no,w.name warehouse,d.id doc_id,d.doc_no,d.doc_type,d.reason,
      p.full_name created_by_name from stock_ledger l join warehouses w on w.id=l.warehouse_id
      left join stock_docs d on d.id=l.doc_id left join profiles p on p.id=d.created_by
      where l.material_id=p_material and (p_wh is null or l.warehouse_id=p_wh) order by l.at desc,l.id desc limit 20
  ) x;
  return jsonb_build_object('material',result,'balances',balances,'lots',lots,'projects',projects_json,'on_order',ordered,'transactions',transactions);
end $$;
revoke all on function stock_detail(uuid,uuid) from public,anon;
grant execute on function stock_detail(uuid,uuid) to authenticated;
