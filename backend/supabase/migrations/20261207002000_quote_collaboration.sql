create table quotation_threads (
  quotation_id uuid primary key references quotations(id) on delete cascade,
  channel_id uuid not null unique references chat_channels(id) on delete cascade
);
alter table quotation_threads enable row level security;
revoke all on quotation_threads from anon,authenticated;

create function quote_collaborate(p_id uuid,p_action text,p_payload jsonb default '{}') returns uuid
language plpgsql security definer set search_path=public as $$
declare q quotations; target uuid; recipient uuid; result uuid; title text;
begin
  if auth.uid() is null or not has_perm('purchasing','view') or not has_perm('prices','view') then raise exception 'Purchase document access denied'; end if;
  select * into q from quotations where id=p_id;
  if not found then raise exception 'Purchase document not found'; end if;
  if p_action in ('thread','share') then
    if not has_perm('chat','view') then raise exception 'Chat access denied'; end if;
    if p_action='thread' then
      perform pg_advisory_xact_lock(hashtextextended('quote-thread:'||p_id,0));
      select channel_id into target from quotation_threads where quotation_id=p_id;
      if target is null then
        insert into chat_channels(name,is_direct) values('Báo giá '||q.code,false) returning id into target;
        insert into quotation_threads values(p_id,target);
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
    insert into chat_messages(channel_id,body) values(target,'Báo giá '||q.code||E'\n/purchasing/quotes/'||p_id);
    return target;
  elsif p_action='task' then
    title:=btrim(p_payload->>'title'); recipient:=nullif(p_payload->>'assignee_id','')::uuid;
    if nullif(title,'') is null then raise exception 'Task title required'; end if;
    if not exists(select 1 from profiles where id=recipient and active) then raise exception 'Recipient not found'; end if;
    insert into tasks(title,description,assignee_id,due_date,ref_table,ref_id)
      values(title,p_payload->>'description',recipient,nullif(p_payload->>'due_date','')::date,'quotations',p_id) returning id into result;
    perform notify(recipient,'Công việc mới',title,'/inbox');
    return result;
  else raise exception 'Invalid collaboration action'; end if;
end $$;
revoke all on function quote_collaborate(uuid,text,jsonb) from public,anon;
grant execute on function quote_collaborate(uuid,text,jsonb) to authenticated;

alter function save_purchase_document(text,uuid,jsonb,jsonb,timestamptz,boolean) rename to save_purchase_document_internal;
revoke all on function save_purchase_document_internal(text,uuid,jsonb,jsonb,timestamptz,boolean) from public,anon,authenticated;
create function save_purchase_document(p_kind text,p_id uuid,p_head jsonb,p_lines jsonb,
  p_expected_updated_at timestamptz default null,p_submit boolean default false) returns jsonb
language plpgsql security definer set search_path=public as $$
begin
  if p_kind='quote' and exists(select 1 from quotations where id=p_id) and not quote_can('update') then raise exception 'Purchase editing denied'; end if;
  return save_purchase_document_internal(p_kind,p_id,p_head,p_lines,p_expected_updated_at,p_submit);
end $$;
revoke all on function save_purchase_document(text,uuid,jsonb,jsonb,timestamptz,boolean) from public,anon;
grant execute on function save_purchase_document(text,uuid,jsonb,jsonb,timestamptz,boolean) to authenticated;
