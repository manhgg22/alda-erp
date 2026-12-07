alter table purchase_orders drop constraint purchase_orders_status_check;
alter table purchase_orders add constraint purchase_orders_status_check check(status in ('draft','pending','approved','rejected','sent','partial','received','closed','cancelled'));
alter table purchase_orders add column reject_reason text, add column cancel_reason text,
  add column sent_at timestamptz, add column sent_by uuid references profiles(id);

create table po_approval_rules (
  id uuid primary key default gen_random_uuid(), min_amount numeric not null default 0,
  max_amount numeric, roles text[] not null, priority integer not null default 100, active boolean not null default true
);
-- Read from the original approval_rules on 2026-12-07. Administrative editing is deferred.
insert into po_approval_rules(min_amount,max_amount,roles) values(0,50000000,array['purchasing']),(50000000,null,array['purchasing','admin']);
alter table po_approval_rules enable row level security;
create policy po_rules_read on po_approval_rules for select to authenticated using(has_perm('purchasing','view'));
revoke insert,update,delete on po_approval_rules from authenticated,anon;

create table po_approval_steps (
  id uuid primary key default gen_random_uuid(), po_id uuid not null references purchase_orders(id) on delete cascade,
  round integer not null, level integer not null, role_id text not null references roles(id),
  status text not null default 'pending' check(status in ('pending','approved','rejected','cancelled')),
  decided_by uuid references profiles(id), decided_at timestamptz, comment text,
  unique(po_id,round,level)
);
create table po_events (
  id uuid primary key default gen_random_uuid(), po_id uuid not null references purchase_orders(id) on delete cascade,
  action text not null, actor_id uuid default auth.uid() references profiles(id), note text, at timestamptz not null default now()
);
create table po_comments (
  id uuid primary key default gen_random_uuid(), po_id uuid not null references purchase_orders(id) on delete cascade,
  author_id uuid not null default auth.uid() references profiles(id), body text not null check(length(trim(body))>0), at timestamptz not null default now()
);
alter table po_approval_steps enable row level security;
alter table po_events enable row level security;
alter table po_comments enable row level security;
create policy po_steps_read on po_approval_steps for select to authenticated using(has_perm('purchasing','view'));
create policy po_events_read on po_events for select to authenticated using(has_perm('purchasing','view'));
create policy po_comments_read on po_comments for select to authenticated using(has_perm('purchasing','view'));
create policy po_comments_insert on po_comments for insert to authenticated with check(has_perm('purchasing','view') and author_id=auth.uid());
revoke insert,update,delete on po_approval_steps,po_events from authenticated,anon;
revoke update,delete on po_comments from authenticated,anon;

create function po_workflow_event() returns trigger
language plpgsql security definer set search_path=public as $$
declare rule po_approval_rules; round_no integer; role_name text; level_no integer:=0; line record; committed numeric;
begin
  if tg_op='INSERT' then
    insert into po_events(po_id,action) values(new.id,'created');
    return new;
  end if;
  if new.status is not distinct from old.status then return new; end if;
  if new.status='pending' then
    select * into rule from po_approval_rules where active and new.total>=min_amount and (max_amount is null or new.total<max_amount)
      order by priority,min_amount desc,id limit 1;
    if not found then raise exception 'No matching PO approval rule'; end if;
    select coalesce(max(round),0)+1 into round_no from po_approval_steps where po_id=new.id;
    foreach role_name in array rule.roles loop
      level_no:=level_no+1;
      insert into po_approval_steps(po_id,round,level,role_id) values(new.id,round_no,level_no,role_name);
    end loop;
  end if;
  if new.status='approved' and old.status='pending' then
    for line in select l.id,l.qty from pr_lines l where l.id in(select pr_line_id from po_lines where po_id=new.id) order by l.id for update loop
      select coalesce(sum(pl.qty),0) into committed from po_lines pl join purchase_orders p on p.id=pl.po_id
        where pl.pr_line_id=line.id and p.status in ('approved','sent','partial','received','closed');
      if committed>line.qty then raise exception 'Purchase quantity exceeds approved PR quantity'; end if;
      update pr_lines set ordered_qty=committed where id=line.id;
    end loop;
  end if;
  insert into po_events(po_id,action,note) values(new.id,new.status,case new.status when 'rejected' then new.reject_reason when 'cancelled' then new.cancel_reason end);
  return new;
end $$;
create trigger po_workflow_event after insert or update of status on purchase_orders for each row execute function po_workflow_event();

create function po_action(p_id uuid,p_action text,p_comment text default null) returns jsonb
language plpgsql security definer set search_path=public as $$
declare doc purchase_orders; step po_approval_steps; next_role text;
begin
  if auth.uid() is null or not has_perm('purchasing','view') then raise exception 'PO access denied'; end if;
  select * into doc from purchase_orders where id=p_id for update;
  if not found then raise exception 'PO not found'; end if;
  if p_action in ('approve','reject') then
    if not has_perm('purchasing','approve') or doc.status<>'pending' then raise exception 'PO approval denied'; end if;
    select * into step from po_approval_steps where po_id=p_id and round=(select max(round) from po_approval_steps where po_id=p_id)
      and status='pending' order by level limit 1 for update;
    if not found or (my_role()<>'admin' and my_role()<>step.role_id) then raise exception 'Not the current approval step'; end if;
    if p_action='reject' and nullif(trim(p_comment),'') is null then raise exception 'Rejection reason required'; end if;
    update po_approval_steps set status=case p_action when 'approve' then 'approved' else 'rejected' end,
      decided_by=auth.uid(),decided_at=now(),comment=nullif(trim(p_comment),'') where id=step.id;
    if p_action='reject' then
      update po_approval_steps set status='cancelled' where po_id=p_id and round=step.round and status='pending';
      update purchase_orders set status='rejected',reject_reason=trim(p_comment),updated_at=clock_timestamp() where id=p_id;
    elsif not exists(select 1 from po_approval_steps where po_id=p_id and round=step.round and status='pending') then
      update purchase_orders set status='approved',approved_by=auth.uid(),approved_at=now(),reject_reason=null,updated_at=clock_timestamp() where id=p_id;
    else
      insert into po_events(po_id,action,note) values(p_id,'approval_step',p_comment);
      select role_id into next_role from po_approval_steps where po_id=p_id and round=step.round and status='pending' order by level limit 1;
      perform notify(p.id,'PO chờ duyệt',doc.code,'/purchasing/po/'||p_id) from profiles p where p.active and p.role_id=next_role;
    end if;
  elsif p_action='submit' then
    if not has_perm('purchasing','edit') or not has_perm('purchasing.po_submit','edit') or doc.status not in ('draft','rejected') then raise exception 'PO submission denied'; end if;
    if not exists(select 1 from po_lines where po_id=p_id) then raise exception 'Document requires at least one line'; end if;
    update purchase_orders set status='pending',submitted_at=now(),updated_at=clock_timestamp() where id=p_id;
  elsif p_action='sent' then
    if not has_perm('purchasing','edit') or not has_perm('purchasing.po_send','edit') or doc.status<>'approved' then raise exception 'PO cannot be marked sent'; end if;
    update purchase_orders set status='sent',sent_at=now(),sent_by=auth.uid(),updated_at=clock_timestamp() where id=p_id;
  elsif p_action='cancel' then
    if not has_perm('purchasing','edit') or not has_perm('purchasing.po_cancel','edit') or doc.status not in ('draft','rejected','pending') then raise exception 'PO cancellation denied'; end if;
    if nullif(trim(p_comment),'') is null then raise exception 'Cancellation reason required'; end if;
    update po_approval_steps set status='cancelled' where po_id=p_id and status='pending';
    update purchase_orders set status='cancelled',cancel_reason=trim(p_comment),updated_at=clock_timestamp() where id=p_id;
  else raise exception 'Unknown PO action'; end if;
  select * into doc from purchase_orders where id=p_id;
  return to_jsonb(doc);
end $$;

create function po_copy(p_id uuid) returns uuid
language plpgsql security definer set search_path=public as $$
declare source purchase_orders; result uuid:=gen_random_uuid();
begin
  if auth.uid() is null or not has_perm('purchasing','edit') or not has_perm('prices','view') then raise exception 'PO copy denied'; end if;
  select * into source from purchase_orders where id=p_id for share;
  if not found then raise exception 'PO not found'; end if;
  insert into purchase_orders(id,supplier_id,warehouse_id,order_date,expected_date,payment_terms,delivery_address,note,total,created_by)
    values(result,source.supplier_id,source.warehouse_id,current_date,source.expected_date,source.payment_terms,source.delivery_address,source.note,source.total,auth.uid());
  insert into po_lines(po_id,material_id,description,unit,qty,unit_price,tax_rate,note,position)
    select result,material_id,description,unit,qty,unit_price,tax_rate,note,position from po_lines where po_id=p_id;
  return result;
end $$;

alter function purchase_document_get(text,uuid) rename to purchase_document_get_guarded;
revoke all on function purchase_document_get_guarded(text,uuid) from authenticated,public,anon;
create function purchase_document_get(p_kind text,p_id uuid) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare result jsonb; extra jsonb; steps jsonb; events jsonb; comments jsonb; receipts jsonb; current_step po_approval_steps;
begin
  result:=purchase_document_get_guarded(p_kind,p_id);
  if p_kind<>'po' then return result; end if;
  select jsonb_build_object('supplier_name',s.name,'warehouse_name',w.name,'creator',u.full_name,'quote_code',q.code,
    'pr_codes',(select string_agg(distinct r.code,', ') from po_lines l join pr_lines pl on pl.id=l.pr_line_id join purchase_requests r on r.id=pl.pr_id where l.po_id=p_id))
    into extra from purchase_orders p join partners s on s.id=p.supplier_id left join warehouses w on w.id=p.warehouse_id
    left join profiles u on u.id=p.created_by left join quotations q on q.id=p.quotation_id where p.id=p_id;
  select coalesce(jsonb_agg(to_jsonb(s)||jsonb_build_object('decider',p.full_name,'role_name',r.name) order by s.round,s.level),'[]') into steps
    from po_approval_steps s left join profiles p on p.id=s.decided_by left join roles r on r.id=s.role_id where s.po_id=p_id;
  select coalesce(jsonb_agg(to_jsonb(e)||jsonb_build_object('actor',p.full_name) order by e.at),'[]') into events from po_events e left join profiles p on p.id=e.actor_id where e.po_id=p_id;
  select coalesce(jsonb_agg(to_jsonb(c)||jsonb_build_object('author',p.full_name) order by c.at),'[]') into comments from po_comments c left join profiles p on p.id=c.author_id where c.po_id=p_id;
  select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'code',d.doc_no,'date',d.doc_date,'status',d.status) order by d.created_at),'[]') into receipts from stock_docs d where d.po_id=p_id and d.doc_type='receipt';
  select * into current_step from po_approval_steps where po_id=p_id and round=(select max(round) from po_approval_steps where po_id=p_id) and status='pending' order by level limit 1;
  return jsonb_build_object('head',(result->'head')||extra,'lines',result->'lines','steps',steps,'events',events,'comments',comments,'receipts',receipts,
    'can_decide',coalesce(result->'head'->>'status'='pending' and has_perm('purchasing','approve') and (my_role()='admin' or my_role()=current_step.role_id),false));
end $$;
revoke all on function po_action(uuid,text,text),po_copy(uuid),purchase_document_get(text,uuid) from public,anon;
grant execute on function po_action(uuid,text,text),po_copy(uuid),purchase_document_get(text,uuid) to authenticated;
