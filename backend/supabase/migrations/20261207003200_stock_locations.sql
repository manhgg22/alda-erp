alter table bin_locations add column parent_id uuid references bin_locations(id);
alter table bin_locations add column sort integer not null default 0;
alter table bin_locations add column active boolean not null default true;
alter table bin_locations add column note text;

create function location_list(p_wh uuid) returns jsonb language plpgsql stable security definer set search_path=public as $$
declare result jsonb;
begin
  if auth.uid() is null or not has_perm('warehouse','view') then raise exception 'Warehouse access denied'; end if;
  with recursive tree as (
    select b.*,b.code path,array[b.id] ancestors from bin_locations b where warehouse_id=p_wh and parent_id is null
    union all select b.*,t.path||' / '||b.code,t.ancestors||b.id from bin_locations b join tree t on b.parent_id=t.id where b.warehouse_id=p_wh and not(b.id=any(t.ancestors))
  ) select coalesce(jsonb_agg(to_jsonb(t)-'ancestors'||jsonb_build_object('items',(select count(*) from (
    select l.material_id,l.lot_no,l.serial_no from stock_ledger l where l.bin_id=t.id group by l.material_id,l.lot_no,l.serial_no having sum(qty)>0
  ) x)) order by t.sort,t.path),'[]') into result from tree t;
  return result;
end $$;
revoke all on function location_list(uuid) from public,anon;
grant execute on function location_list(uuid) to authenticated;

create function stock_location_rows(p_wh uuid,p_missing boolean default false) returns jsonb language plpgsql stable security definer set search_path=public as $$
declare result jsonb;
begin
  if auth.uid() is null or not has_perm('warehouse','view') then raise exception 'Warehouse access denied'; end if;
  with locations as (select value->>'id' id,value->>'path' path from jsonb_array_elements(location_list(p_wh)))
  select coalesce(jsonb_agg(to_jsonb(x) order by code,lot_no),'[]') into result from (
    select m.id material_id,m.code,m.name,u.code unit,l.lot_no,l.serial_no,l.heat_no,l.bin_id location_id,b.path location,
      sum(l.qty) qty,case when u.code='kg' then sum(l.qty) end kg
    from stock_ledger l join materials m on m.id=l.material_id left join units u on u.id=m.unit_id left join locations b on b.id=l.bin_id::text
    where l.warehouse_id=p_wh and (not p_missing or l.bin_id is null)
    group by m.id,u.code,l.lot_no,l.serial_no,l.heat_no,l.bin_id,b.path having sum(l.qty)>0
  ) x;
  return result;
end $$;
revoke all on function stock_location_rows(uuid,boolean) from public,anon;
grant execute on function stock_location_rows(uuid,boolean) to authenticated;
