alter table materials add column class1 text;
alter table materials add column class2 text;
alter table materials add column class3 text;
alter table materials add column unit_conversions jsonb not null default '[]';

-- Cost layers are private; quantities remain readable through existing views.
create table stock_line_costs (
  line_id uuid primary key references stock_doc_lines(id) on delete cascade,
  unit_cost numeric not null check(unit_cost>=0)
);
create table stock_ledger_costs (
  ledger_id bigint primary key references stock_ledger(id) on delete cascade,
  unit_cost numeric not null check(unit_cost>=0), value numeric not null
);
alter table stock_line_costs enable row level security;
alter table stock_ledger_costs enable row level security;
revoke all on stock_line_costs,stock_ledger_costs from public,anon,authenticated;

create function stock_apply_cost() returns trigger
language plpgsql security definer set search_path=public as $$
declare quantity numeric; inventory_value numeric; cost numeric; source_warehouse uuid;
begin
  -- All posting paths serialize on the same material/warehouse pair. The outer
  -- posting RPC locks all pairs in order before checking stock or inserting.
  perform pg_advisory_xact_lock(hashtextextended(new.material_id::text||':'||new.warehouse_id::text,26));
  select coalesce(sum(l.qty),0),coalesce(sum(c.value),0) into quantity,inventory_value
    from stock_ledger l left join stock_ledger_costs c on c.ledger_id=l.id
    where l.material_id=new.material_id and l.warehouse_id=new.warehouse_id and l.id<>new.id;
  cost:=case when quantity>0 then greatest(0,inventory_value/quantity) else 0 end;
  if new.source='receipt' then
    select coalesce((select unit_cost from stock_line_costs where line_id=new.doc_line_id),0) into cost;
  elsif new.source='transfer' and new.qty>0 then
    select c.unit_cost into cost from stock_ledger l join stock_ledger_costs c on c.ledger_id=l.id
      where l.doc_line_id=new.doc_line_id and l.qty<0 order by l.id desc limit 1;
    if cost is null then raise exception 'Transfer issue cost missing'; end if;
  end if;
  insert into stock_ledger_costs(ledger_id,unit_cost,value) values(new.id,cost,new.qty*cost);
  return new;
end $$;

-- Existing ledgers have no purchase-cost evidence. Retain their quantities with
-- zero historical cost rather than retroactively inventing a purchase price.
insert into stock_ledger_costs select id,0,0 from stock_ledger;
create trigger stock_cost_entry after insert on stock_ledger for each row execute function stock_apply_cost();

create function stock_values(p_material uuid,p_warehouse uuid) returns numeric
language sql stable security definer set search_path=public as $$
  select case when auth.uid() is not null and has_perm('warehouse.stock','view') and has_perm('prices','view') then
    (select coalesce(sum(c.value),0) from stock_ledger l join stock_ledger_costs c on c.ledger_id=l.id
      where l.material_id=p_material and l.warehouse_id=p_warehouse) end;
$$;
revoke all on function stock_values(uuid,uuid) from public,anon;
grant execute on function stock_values(uuid,uuid) to authenticated;

create function stock_snapshot(p_wh uuid default null) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare rows jsonb;
begin
  if auth.uid() is null or not has_perm('warehouse.stock','view') then raise exception 'Stock access denied'; end if;
  if p_wh is not null and not exists(select 1 from warehouses where id=p_wh) then raise exception 'Warehouse not found'; end if;
  with balance as (
    select l.material_id,l.warehouse_id,sum(l.qty) qty,sum(coalesce(c.value,0)) value
      from stock_ledger l left join stock_ledger_costs c on c.ledger_id=l.id
      where p_wh is null or l.warehouse_id=p_wh group by l.material_id,l.warehouse_id
  ), pending as (
    select l.material_id,d.from_warehouse_id warehouse_id,sum(l.qty) qty from stock_doc_lines l join stock_docs d on d.id=l.doc_id
      where d.doc_type in ('issue','transfer') and d.status='draft' and (p_wh is null or d.from_warehouse_id=p_wh)
      group by l.material_id,d.from_warehouse_id
  ), reserved as (
    select material_id,warehouse_id,sum(qty) qty from material_reservations where released_at is null and (p_wh is null or warehouse_id=p_wh)
      group by material_id,warehouse_id
  ), totals as (
    select m.id,m.code,m.name,m.category_id,c.name category_name,m.kind,m.class1,m.class2,m.class3,m.unit_conversions,m.min_stock,u.code unit,
      coalesce((select sum(qty) from balance where material_id=m.id),0) on_hand,
      coalesce((select sum(qty) from pending where material_id=m.id),0)+coalesce((select sum(qty) from reserved where material_id=m.id),0) pending_out,
      case when has_perm('prices','view') then coalesce((select sum(value) from balance where material_id=m.id),0) end stock_value,
      case when p_wh is not null then (select name from warehouses where id=p_wh) else
        (select string_agg(w.name,', ' order by w.name) from balance b join warehouses w on w.id=b.warehouse_id where b.material_id=m.id and b.qty<>0) end warehouse
    from materials m left join units u on u.id=m.unit_id left join material_categories c on c.id=m.category_id
    where (m.active or exists(select 1 from balance where material_id=m.id and qty<>0))
      and (p_wh is null or exists(select 1 from balance where material_id=m.id))
  ) select coalesce(jsonb_agg(to_jsonb(t)||jsonb_build_object('available',on_hand-pending_out,
    'stock_status',case when on_hand-pending_out<=0 then 'out' when on_hand-pending_out<=min_stock then 'low' else 'ok' end) order by code),'[]') into rows from totals t;
  return rows;
end $$;
revoke all on function stock_snapshot(uuid) from public,anon;
grant execute on function stock_snapshot(uuid) to authenticated;

create function stock_node_warehouses(p_level text,p_id uuid) returns setof uuid
language sql stable security definer set search_path=public as $$
  select w.id from warehouses w left join departments d on d.id=w.department_id
  where auth.uid() is not null and has_perm('warehouse.stock','view') and
    (p_level='all' or p_level='warehouse' and w.id=p_id or p_level='department' and d.id=p_id or p_level='factory' and d.factory_id=p_id);
$$;
revoke all on function stock_node_warehouses(text,uuid) from public,anon,authenticated;

create function stock_node_report(p_level text default 'all',p_id uuid default null,p_from date default current_date,p_to date default current_date,p_q text default null) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare rows jsonb;
begin
  if auth.uid() is null or not has_perm('warehouse.stock','view') then raise exception 'Stock access denied'; end if;
  if p_from is null or p_to is null or p_from>p_to or p_level not in ('all','warehouse','department','factory') then raise exception 'Invalid stock report range'; end if;
  with movement as (
    select l.*,coalesce(c.value,0) value,(l.at at time zone 'Asia/Ho_Chi_Minh')::date movement_date
    from stock_ledger l left join stock_ledger_costs c on c.ledger_id=l.id
    where l.warehouse_id in(select stock_node_warehouses(p_level,p_id)) and l.at<(p_to+1)::timestamp at time zone 'Asia/Ho_Chi_Minh'
  ), result as (
    select m.id,m.code,m.name,u.code unit,
      coalesce(sum(l.qty) filter(where movement_date<p_from),0) opening,
      coalesce(sum(l.qty) filter(where movement_date>=p_from and source='receipt'),0) qty_in,
      coalesce(-sum(l.qty) filter(where movement_date>=p_from and source='issue'),0) qty_out,
      coalesce(sum(l.qty) filter(where movement_date>=p_from and source='transfer' and qty>0),0) transfer_in,
      coalesce(-sum(l.qty) filter(where movement_date>=p_from and source='transfer' and qty<0),0) transfer_out,
      coalesce(sum(l.qty) filter(where movement_date>=p_from and source='stocktake'),0) adjustment,
      coalesce(sum(l.qty),0) closing,
      case when has_perm('prices','view') then coalesce(sum(l.value),0) end closing_value
    from movement l join materials m on m.id=l.material_id left join units u on u.id=m.unit_id
    where p_q is null or m.code ilike '%'||p_q||'%' or m.name ilike '%'||p_q||'%'
    group by m.id,u.code
  ) select coalesce(jsonb_agg(to_jsonb(r) order by code),'[]') into rows from result r
    where opening<>0 or qty_in<>0 or qty_out<>0 or transfer_in<>0 or transfer_out<>0 or adjustment<>0 or closing<>0;
  return jsonb_build_object('rows',rows,'price',has_perm('prices','view'));
end $$;
revoke all on function stock_node_report(text,uuid,date,date,text) from public,anon;
grant execute on function stock_node_report(text,uuid,date,date,text) to authenticated;

create function stock_node_bins(p_level text default 'all',p_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare rows jsonb;
begin
  if auth.uid() is null or not has_perm('warehouse.stock','view') then raise exception 'Stock access denied'; end if;
  select coalesce(jsonb_agg(to_jsonb(t) order by warehouse,bin,code),'[]') into rows from (
    select concat_ws(':',l.warehouse_id,l.bin_id,l.material_id,l.lot_no,l.serial_no) id,b.code bin,w.name warehouse,w.id warehouse_id,
      m.code,m.name,l.lot_no,l.serial_no,sum(l.qty) qty
    from stock_ledger l join materials m on m.id=l.material_id join warehouses w on w.id=l.warehouse_id left join bin_locations b on b.id=l.bin_id
    where l.warehouse_id in(select stock_node_warehouses(p_level,p_id))
    group by l.warehouse_id,l.bin_id,l.material_id,b.code,w.name,w.id,m.code,m.name,l.lot_no,l.serial_no having sum(l.qty)<>0
  ) t;
  return rows;
end $$;
revoke all on function stock_node_bins(text,uuid) from public,anon;
grant execute on function stock_node_bins(text,uuid) to authenticated;
