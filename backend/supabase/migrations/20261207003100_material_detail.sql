alter table materials add column tracking text not null default 'none' check(tracking in ('none','lot','serial','heat'));
alter table materials add column specifications jsonb not null default '{}';
update materials set tracking='lot' where track_lot;

create table material_files (
  id uuid primary key default gen_random_uuid(),material_id uuid not null references materials(id) on delete cascade,
  name text not null,path text not null unique,mime_type text,is_image boolean not null default false,
  created_at timestamptz not null default now(),created_by uuid not null default auth.uid() references profiles(id)
);
alter table material_files enable row level security;
create policy material_files_sel on material_files for select to authenticated using(has_perm('materials.items','view'));
create policy material_files_ins on material_files for insert to authenticated with check(has_perm('materials.items','edit') and created_by=auth.uid() and split_part(path,'/',1)=material_id::text);
create policy material_files_del on material_files for delete to authenticated using(has_perm('materials.items','edit'));
insert into storage.buckets(id,name,public) values('material-files','material-files',false);
create policy material_files_storage_read on storage.objects for select to authenticated using(bucket_id='material-files' and has_perm('materials.items','view') and exists(select 1 from material_files f where f.path=storage.objects.name));
create policy material_files_storage_insert on storage.objects for insert to authenticated with check(bucket_id='material-files' and has_perm('materials.items','edit') and exists(select 1 from materials where id::text=split_part(storage.objects.name,'/',1)));
create policy material_files_storage_delete on storage.objects for delete to authenticated using(bucket_id='material-files' and has_perm('materials.items','edit'));

create table material_suppliers (
  id uuid primary key default gen_random_uuid(),material_id uuid not null references materials(id) on delete cascade,
  supplier_id uuid not null references partners(id),is_preferred boolean not null default false,lead_time_days integer check(lead_time_days>=0),
  unique(material_id,supplier_id)
);
alter table material_suppliers enable row level security;
create policy material_suppliers_sel on material_suppliers for select to authenticated using(has_perm('materials.items','view'));
create policy material_suppliers_ins on material_suppliers for insert to authenticated with check(has_perm('materials.items','edit'));
create policy material_suppliers_upd on material_suppliers for update to authenticated using(has_perm('materials.items','edit')) with check(has_perm('materials.items','edit'));
create policy material_suppliers_del on material_suppliers for delete to authenticated using(has_perm('materials.items','edit'));
insert into material_suppliers(material_id,supplier_id,is_preferred) select id,main_supplier_id,true from materials where main_supplier_id is not null;
create table material_supplier_prices(link_id uuid primary key references material_suppliers(id) on delete cascade,last_price numeric check(last_price>=0));
alter table material_supplier_prices enable row level security;
revoke all on material_supplier_prices from public,anon,authenticated;

create function material_detail(p_material uuid) returns jsonb language plpgsql stable security definer set search_path=public as $$
declare head jsonb; files jsonb; suppliers jsonb; projects_json jsonb; transactions jsonb;
begin
  if auth.uid() is null or not has_perm('materials.items','view') then raise exception 'Material access denied'; end if;
  select to_jsonb(m)||jsonb_build_object('unit',u.code,'category',c.name,'supplier',p.name) into head from materials m
    left join units u on u.id=m.unit_id left join material_categories c on c.id=m.category_id left join partners p on p.id=m.main_supplier_id where m.id=p_material;
  if head is null then raise exception 'Material not found'; end if;
  select coalesce(jsonb_agg(to_jsonb(f) order by created_at desc),'[]') into files from material_files f where material_id=p_material;
  select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'supplier_id',s.supplier_id,'name',p.name,'is_preferred',s.is_preferred,'lead_time_days',s.lead_time_days,
    'last_price',case when has_perm('prices','view') then (select last_price from material_supplier_prices where link_id=s.id) end) order by s.is_preferred desc,p.name),'[]')
    into suppliers from material_suppliers s join partners p on p.id=s.supplier_id where s.material_id=p_material;
  select coalesce(jsonb_agg(to_jsonb(x) order by code),'[]') into projects_json from (
    select p.id,p.code,p.name,sum(r.qty) qty from material_reservations r join projects p on p.id=r.project_id
      where r.material_id=p_material and r.released_at is null group by p.id
  ) x;
  select coalesce(jsonb_agg(to_jsonb(x) order by at desc,id desc),'[]') into transactions from (
    select l.id,l.at,l.qty,l.source,l.lot_no,l.serial_no,l.heat_no,w.name warehouse,d.id doc_id,d.doc_no,d.reason from stock_ledger l join warehouses w on w.id=l.warehouse_id
      left join stock_docs d on d.id=l.doc_id where l.material_id=p_material order by l.at desc,l.id desc limit 200
  ) x;
  return jsonb_build_object('material',head,'files',files,'suppliers',suppliers,'projects',projects_json,'transactions',transactions);
end $$;
revoke all on function material_detail(uuid) from public,anon;
grant execute on function material_detail(uuid) to authenticated;

-- Catalog children use their observed action gates rather than parent grants.
drop policy materials_ins on materials;
drop policy materials_upd on materials;
drop policy materials_del on materials;
create policy materials_ins on materials for insert to authenticated with check(has_perm('materials.items','create'));
create policy materials_upd on materials for update to authenticated using(has_perm('materials.items','edit')) with check(has_perm('materials.items','edit'));
create policy materials_del on materials for delete to authenticated using(has_perm('materials.items','delete'));
