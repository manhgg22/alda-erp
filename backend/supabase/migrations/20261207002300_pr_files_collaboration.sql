create table pr_threads (
  pr_id uuid primary key references purchase_requests(id) on delete cascade,
  channel_id uuid not null unique references chat_channels(id) on delete cascade
);
alter table pr_threads enable row level security;
revoke all on pr_threads from anon,authenticated;

create function pr_collaborate(p_id uuid,p_action text,p_payload jsonb default '{}') returns uuid
language plpgsql security definer set search_path=public as $$
declare q purchase_requests; target uuid; recipient uuid; result uuid; title text;
begin
  if auth.uid() is null or not has_perm('purchasing','view') then raise exception 'Purchase document access denied'; end if;
  select * into q from purchase_requests where id=p_id;
  if not found then raise exception 'Purchase document not found'; end if;
  if p_action in ('thread','share') then
    if not has_perm('chat','view') then raise exception 'Chat access denied'; end if;
    if p_action='thread' then
      perform pg_advisory_xact_lock(hashtextextended('quote-thread:'||p_id,0));
      select channel_id into target from pr_threads where pr_id=p_id;
      if target is null then
        insert into chat_channels(name,is_direct) values('PR '||q.code,false) returning id into target;
        insert into pr_threads values(p_id,target);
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
    insert into chat_messages(channel_id,body) values(target,'PR '||q.code||E'\n/purchasing/pr/'||p_id);
    return target;
  elsif p_action='task' then
    title:=btrim(p_payload->>'title'); recipient:=nullif(p_payload->>'assignee_id','')::uuid;
    if nullif(title,'') is null then raise exception 'Task title required'; end if;
    if not exists(select 1 from profiles where id=recipient and active) then raise exception 'Recipient not found'; end if;
    insert into tasks(title,description,assignee_id,due_date,ref_table,ref_id)
      values(title,p_payload->>'description',recipient,nullif(p_payload->>'due_date','')::date,'purchase_requests',p_id) returning id into result;
    perform notify(recipient,'Công việc mới',title,'/inbox');
    return result;
  else raise exception 'Invalid collaboration action'; end if;
end $$;
revoke all on function pr_collaborate(uuid,text,jsonb) from public,anon;
grant execute on function pr_collaborate(uuid,text,jsonb) to authenticated;

create table pr_files (
  id uuid primary key default gen_random_uuid(),pr_id uuid not null references purchase_requests(id) on delete cascade,
  line_id uuid references pr_lines(id) on delete cascade, category text not null default 'general' check(category in ('general','comparison')),
  name text not null,path text not null unique,size bigint not null default 0,
  uploaded_by uuid not null default auth.uid() references profiles(id),created_at timestamptz not null default now()
);
alter table pr_files enable row level security;
create policy pr_files_read on pr_files for select to authenticated using(has_perm('purchasing','view') and (category='general' or has_perm('prices','view')));
create policy pr_files_insert on pr_files for insert to authenticated with check(has_perm('purchasing','edit') and uploaded_by=auth.uid()
  and (category='general' or has_perm('prices','view')) and split_part(path,'/',1)=auth.uid()::text and split_part(path,'/',2)=pr_id::text
  and (line_id is null or exists(select 1 from pr_lines where id=line_id and pr_id=pr_files.pr_id)));
create policy pr_files_delete on pr_files for delete to authenticated using(has_perm('purchasing','edit') and (category='general' or has_perm('prices','view')));
revoke update on pr_files from authenticated,anon;
insert into storage.buckets(id,name,public) values('pr-files','pr-files',false) on conflict do nothing;
create policy pr_storage_read on storage.objects for select to authenticated using(bucket_id='pr-files' and has_perm('purchasing','view') and
  (split_part(name,'/',1)=auth.uid()::text or exists(select 1 from pr_files f where f.path=name)));
create policy pr_storage_insert on storage.objects for insert to authenticated with check(bucket_id='pr-files' and has_perm('purchasing','edit') and split_part(name,'/',1)=auth.uid()::text);
create policy pr_storage_delete on storage.objects for delete to authenticated using(bucket_id='pr-files' and has_perm('purchasing','edit') and
  split_part(name,'/',1)=auth.uid()::text and not exists(select 1 from pr_files f where f.path=name));

create function pr_to_po(p_id uuid) returns uuid[]
language plpgsql security definer set search_path=public as $$
declare doc purchase_requests; l record; sid uuid; poid uuid; amount numeric; price numeric; result uuid[]:='{}'; groups jsonb:='{}';
begin
  if auth.uid() is null or not has_perm('purchasing','view') or not has_perm('prices','view') or not has_perm('purchasing','edit') or not purchase_child_allowed('purchasing.po','update') then raise exception 'Purchase creation denied'; end if;
  select * into doc from purchase_requests where id=p_id for update;
  if not found or doc.status not in ('approved','ordering') then raise exception 'PR must be approved before ordering'; end if;
  if doc.warehouse_id is null then raise exception 'Receiving warehouse required'; end if;
  for l in select pl.*,m.name as material_name,u.code as unit_code,m.main_supplier_id from pr_lines pl left join materials m on m.id=pl.material_id left join units u on u.id=m.unit_id where pl.pr_id=p_id order by pl.id for update of pl loop
    select l.qty-coalesce(sum(x.qty),0) into amount from po_lines x join purchase_orders p on p.id=x.po_id where x.pr_line_id=l.id and p.status not in ('cancelled','rejected');
    if amount<=0 then continue; end if;
    sid:=coalesce(l.suggested_supplier_id,l.main_supplier_id);
    if sid is null or not exists(select 1 from partners where id=sid and active and kind in ('supplier','both')) then raise exception 'Suggested supplier required for %',coalesce(l.material_name,l.free_name); end if;
    price:=l.estimated_unit_price;
    if price is null and l.material_id is not null then
      select x.unit_price into price from po_lines x join purchase_orders p on p.id=x.po_id where x.material_id=l.material_id and p.status in ('approved','sent','partial','received','closed') order by p.order_date desc,p.created_at desc limit 1;
    end if;
    poid:=(groups->>sid::text)::uuid;
    if poid is null then
      insert into purchase_orders(supplier_id,warehouse_id,expected_date,delivery_address) values(sid,doc.warehouse_id,doc.need_date,(select address from warehouses where id=doc.warehouse_id)) returning id into poid;
      result:=array_append(result,poid); groups:=groups||jsonb_build_object(sid::text,poid);
    end if;
    insert into po_lines(po_id,pr_line_id,material_id,description,unit,qty,unit_price,tax_rate,note)
      values(poid,l.id,l.material_id,coalesce(l.material_name,l.free_name),coalesce(l.unit_code,l.free_unit),amount,coalesce(price,0),0,l.note);
  end loop;
  update purchase_orders p set total=(select sum(qty*unit_price*(1+tax_rate/100)) from po_lines where po_id=p.id),updated_at=clock_timestamp() where id=any(result);
  return result;
end $$;
revoke all on function pr_to_po(uuid) from public,anon;
grant execute on function pr_to_po(uuid) to authenticated;

