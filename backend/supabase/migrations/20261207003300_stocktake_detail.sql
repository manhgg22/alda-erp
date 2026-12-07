create table stocktake_threads (
  stocktake_id uuid primary key references stocktakes(id) on delete cascade,
  channel_id uuid not null unique references chat_channels(id) on delete cascade
);
alter table stocktake_threads enable row level security;
revoke all on stocktake_threads from anon,authenticated;

create function stocktake_collaborate(p_id uuid,p_action text,p_payload jsonb default '{}') returns uuid
language plpgsql security definer set search_path=public as $$
declare q stocktakes; target uuid; recipient uuid; result uuid; title text;
begin
  if auth.uid() is null or not has_perm('warehouse.count','view') then raise exception 'Stocktake access denied'; end if;
  select * into q from stocktakes where id=p_id;
  if not found then raise exception 'Stocktake not found'; end if;
  if p_action in ('thread','share') then
    if not has_perm('chat','view') then raise exception 'Chat access denied'; end if;
    if p_action='thread' then
      perform pg_advisory_xact_lock(hashtextextended('stocktake-thread:'||p_id,0));
      select channel_id into target from stocktake_threads where stocktake_id=p_id;
      if target is null then
        insert into chat_channels(name,is_direct) values('Kiểm kê '||q.doc_no,false) returning id into target;
        insert into stocktake_threads values(p_id,target);
      end if;
      insert into chat_members(channel_id,user_id) values(target,auth.uid()) on conflict do nothing;
      return target;
    end if;
    target:=nullif(p_payload->>'channel_id','')::uuid;
    recipient:=nullif(p_payload->>'user_id','')::uuid;
    if target is not null then
      if not is_chat_member(target) then raise exception 'Chat access denied'; end if;
    elsif recipient is not null then
      if not exists(select 1 from profiles where id=recipient and active) then raise exception 'Recipient not found'; end if;
      perform pg_advisory_xact_lock(hashtextextended(least(auth.uid()::text,recipient::text)||':'||greatest(auth.uid()::text,recipient::text),0));
      select c.id into target from chat_channels c where c.is_direct
        and exists(select 1 from chat_members where channel_id=c.id and user_id=auth.uid())
        and exists(select 1 from chat_members where channel_id=c.id and user_id=recipient)
        and (select count(*) from chat_members where channel_id=c.id)<=2 limit 1;
      if target is null then
        select full_name into title from profiles where id=recipient;
        insert into chat_channels(name,is_direct) values(title,true) returning id into target;
        insert into chat_members(channel_id,user_id) select target,uid from (select auth.uid() uid union select recipient) u;
      end if;
    else raise exception 'Choose a conversation'; end if;
    insert into chat_messages(channel_id,body) values(target,'Kiểm kê '||q.doc_no||E'\n/warehouse/docs/'||p_id);
    return target;
  elsif p_action='task' then
    title:=btrim(p_payload->>'title'); recipient:=nullif(p_payload->>'assignee_id','')::uuid;
    if nullif(title,'') is null then raise exception 'Task title required'; end if;
    if not exists(select 1 from profiles where id=recipient and active) then raise exception 'Recipient not found'; end if;
    insert into tasks(title,description,assignee_id,due_date,ref_table,ref_id)
      values(title,p_payload->>'description',recipient,nullif(p_payload->>'due_date','')::date,'stocktakes',p_id) returning id into result;
    perform notify(recipient,'Công việc mới',title,'/inbox');
    return result;
  else raise exception 'Invalid collaboration action'; end if;
end $$;
revoke all on function stocktake_collaborate(uuid,text,jsonb) from public,anon;
grant execute on function stocktake_collaborate(uuid,text,jsonb) to authenticated;

alter table stocktakes add column reason text;
alter table stocktakes add column closed_by uuid references profiles(id);
create function stocktake_record_closer() returns trigger language plpgsql as $$
begin
  if new.status='closed' and old.status<>'closed' then new.closed_by:=auth.uid(); end if;
  return new;
end $$;
create trigger stocktake_closer before update on stocktakes for each row execute function stocktake_record_closer();

create table stocktake_files (
  id uuid primary key default gen_random_uuid(),stocktake_id uuid not null references stocktakes(id) on delete cascade,
  name text not null,path text not null unique,size bigint not null default 0,
  uploaded_by uuid not null default auth.uid() references profiles(id),created_at timestamptz not null default now()
);
alter table stocktake_files enable row level security;
create policy stocktake_files_read on stocktake_files for select to authenticated using(has_perm('warehouse.count','view'));
create policy stocktake_files_insert on stocktake_files for insert to authenticated with check(stocktake_editable(stocktake_id) and uploaded_by=auth.uid()
  and split_part(path,'/',1)=auth.uid()::text and split_part(path,'/',2)=stocktake_id::text);
create policy stocktake_files_delete on stocktake_files for delete to authenticated using(stocktake_editable(stocktake_id));
revoke update on stocktake_files from authenticated,anon;
insert into storage.buckets(id,name,public) values('stocktake-files','stocktake-files',false);
create policy stocktake_storage_read on storage.objects for select to authenticated using(bucket_id='stocktake-files' and has_perm('warehouse.count','view')
  and exists(select 1 from stocktake_files f where f.path=storage.objects.name));
create policy stocktake_storage_insert on storage.objects for insert to authenticated with check(bucket_id='stocktake-files' and has_perm('warehouse.count','edit')
  and split_part(name,'/',1)=auth.uid()::text and exists(select 1 from stocktakes s where s.id::text=split_part(storage.objects.name,'/',2) and s.status in ('draft','counting')));
create policy stocktake_storage_delete on storage.objects for delete to authenticated using(bucket_id='stocktake-files' and has_perm('warehouse.count','edit')
  and split_part(name,'/',1)=auth.uid()::text and not exists(select 1 from stocktake_files f where f.path=storage.objects.name));

create function stocktake_detail(p_id uuid) returns jsonb language plpgsql stable security definer set search_path=public as $$
declare head jsonb; lines jsonb; files jsonb;
begin
  if auth.uid() is null or not has_perm('warehouse.count','view') then raise exception 'Stocktake access denied'; end if;
  select to_jsonb(s)||jsonb_build_object('code',s.doc_no,'warehouse',w.name,'creator',p.full_name,'closer',c.full_name)
    into head from stocktakes s join warehouses w on w.id=s.warehouse_id left join profiles p on p.id=s.created_by left join profiles c on c.id=s.closed_by where s.id=p_id;
  if head is null then raise exception 'Stocktake not found'; end if;
  select coalesce(jsonb_agg(to_jsonb(l)||jsonb_build_object('code',m.code,'name',m.name,'unit',u.code,'bin',b.code) order by m.code,l.id),'[]') into lines
    from stocktake_lines l join materials m on m.id=l.material_id left join units u on u.id=m.unit_id left join bin_locations b on b.id=l.bin_id where l.stocktake_id=p_id;
  select coalesce(jsonb_agg(to_jsonb(f) order by created_at),'[]') into files from stocktake_files f where stocktake_id=p_id;
  return jsonb_build_object('head',head,'lines',lines,'files',files,'can_edit',stocktake_editable(p_id));
end $$;
revoke all on function stocktake_detail(uuid) from public,anon;
grant execute on function stocktake_detail(uuid) to authenticated;

