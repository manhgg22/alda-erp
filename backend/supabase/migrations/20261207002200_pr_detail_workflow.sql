alter table purchase_requests add column cancel_reason text;
create function purchase_child_allowed(p_module text,p_action text) returns boolean
language plpgsql stable security definer set search_path=public as $$
declare v boolean; a text:=case p_action when 'edit' then 'update' else p_action end;
begin
  if auth.uid() is null or not has_perm('purchasing','view') then return false; end if;
  if my_role()='admin' then return true; end if;
  select allowed into v from user_perm_overrides where user_id=auth.uid() and module=p_module and action=a;
  if found then return v; end if;
  select allowed into v from role_permissions where role_id=my_role() and module=p_module and action=a;
  return coalesce(v,true);
end $$;
revoke all on function purchase_child_allowed(text,text) from public,anon;
grant execute on function purchase_child_allowed(text,text) to authenticated;
create or replace function pr_draft_editable(p_id uuid) returns boolean
language sql stable security definer set search_path=public as $$
  select auth.uid() is not null and has_perm('purchasing','create') and purchase_child_allowed('purchasing.pr','update') and
    exists(select 1 from purchase_requests where id=p_id and status in ('draft','rejected') and (requested_by=auth.uid() or my_role()='admin'));
$$;

create table pr_approval_steps (
  id uuid primary key default gen_random_uuid(), pr_id uuid not null references purchase_requests(id) on delete cascade,
  round integer not null, level integer not null, role_id text not null references roles(id), status text not null default 'pending',
  decided_by uuid references profiles(id), decided_at timestamptz, comment text, unique(pr_id,round,level)
);
create table pr_events (
  id uuid primary key default gen_random_uuid(), pr_id uuid not null references purchase_requests(id) on delete cascade,
  action text not null, actor_id uuid default auth.uid() references profiles(id), note text, at timestamptz not null default now()
);
create table pr_comments (
  id uuid primary key default gen_random_uuid(), pr_id uuid not null references purchase_requests(id) on delete cascade,
  author_id uuid not null default auth.uid() references profiles(id), body text not null check(length(btrim(body))>0), at timestamptz not null default now()
);
alter table pr_approval_steps enable row level security;
alter table pr_events enable row level security;
alter table pr_comments enable row level security;
create policy pr_steps_read on pr_approval_steps for select to authenticated using(has_perm('purchasing','view'));
create policy pr_events_read on pr_events for select to authenticated using(has_perm('purchasing','view'));
create policy pr_comments_read on pr_comments for select to authenticated using(has_perm('purchasing','view'));
create policy pr_comments_write on pr_comments for insert to authenticated with check(has_perm('purchasing','view') and author_id=auth.uid());
revoke insert,update,delete on pr_approval_steps,pr_events from authenticated,anon;
revoke update,delete on pr_comments from authenticated,anon;

create function pr_workflow_event() returns trigger
language plpgsql security definer set search_path=public as $$
declare amount numeric; next_round integer;
begin
  if tg_op='UPDATE' and new.status=old.status then return new; end if;
  if new.status='pending' then
    select coalesce(sum(qty*estimated_unit_price),0) into amount from pr_lines where pr_id=new.id;
    select coalesce(max(round),0)+1 into next_round from pr_approval_steps where pr_id=new.id;
    insert into pr_approval_steps(pr_id,round,level,role_id) values(new.id,next_round,1,'purchasing');
    if amount>=20000000 then insert into pr_approval_steps(pr_id,round,level,role_id) values(new.id,next_round,2,'admin'); end if;
  end if;
  insert into pr_events(pr_id,action,note) values(new.id,case when tg_op='INSERT' then 'created' else new.status end,
    case when new.status='cancelled' then new.cancel_reason when new.status='rejected' then new.reject_reason end);
  return new;
end $$;
create trigger pr_workflow_event after insert or update of status on purchase_requests for each row execute function pr_workflow_event();

create function pr_can_decide(p_id uuid) returns boolean
language sql stable security definer set search_path=public as $$
  select auth.uid() is not null and has_perm('purchasing','approve') and exists(select 1 from purchase_requests p join lateral (
    select s.role_id from pr_approval_steps s where s.pr_id=p.id and s.round=(select max(round) from pr_approval_steps where pr_id=p.id)
      and s.status='pending' order by s.level limit 1) step on true where p.id=p_id and p.status='pending' and (my_role()='admin' or step.role_id=my_role()));
$$;
revoke all on function pr_can_decide(uuid) from public,anon;
grant execute on function pr_can_decide(uuid) to authenticated;

create function pr_detail(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare doc purchase_requests; head jsonb; lines jsonb; steps jsonb; events jsonb; comments jsonb; orders jsonb; prices boolean:=has_perm('prices','view');
begin
  if auth.uid() is null or not has_perm('purchasing','view') then raise exception 'PR access denied'; end if;
  select * into doc from purchase_requests where id=p_id;
  if not found then raise exception 'PR not found'; end if;
  select to_jsonb(doc)||jsonb_build_object('requester',p.full_name,'creator',p.full_name,'warehouse',w.name,'total',case when prices then coalesce(pr_estimated_total(p_id),0) end)
    into head from (select 1) dummy left join profiles p on p.id=doc.requested_by left join warehouses w on w.id=doc.warehouse_id;
  select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'material_id',l.material_id,'code',m.code,'name',coalesce(m.name,l.free_name),'unit',coalesce(u.code,l.free_unit),
    'qty',l.qty,'ordered_qty',l.ordered_qty,'received_qty',l.received_qty,'note',l.note,'supplier',s.name,'supplier_id',l.suggested_supplier_id,
    'unit_price',case when prices then l.estimated_unit_price end,'allocations',(select coalesce(jsonb_agg(jsonb_build_object('project_id',a.project_id,'project',p.code,'qty',a.qty)),'[]') from pr_line_allocations a join projects p on p.id=a.project_id where a.pr_line_id=l.id)) order by l.id),'[]') into lines
    from pr_lines l left join materials m on m.id=l.material_id left join units u on u.id=m.unit_id left join partners s on s.id=l.suggested_supplier_id where l.pr_id=p_id;
  select coalesce(jsonb_agg(to_jsonb(s)||jsonb_build_object('decider',p.full_name,'role_name',r.name) order by round,level),'[]') into steps
    from pr_approval_steps s left join profiles p on p.id=s.decided_by join roles r on r.id=s.role_id where s.pr_id=p_id;
  select coalesce(jsonb_agg(to_jsonb(e)||jsonb_build_object('actor',p.full_name) order by e.at),'[]') into events from pr_events e left join profiles p on p.id=e.actor_id where e.pr_id=p_id;
  select coalesce(jsonb_agg(to_jsonb(c)||jsonb_build_object('author',p.full_name) order by c.at),'[]') into comments from pr_comments c left join profiles p on p.id=c.author_id where c.pr_id=p_id;
  select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'code',p.code,'status',p.status)),'[]') into orders from purchase_orders p where exists(select 1 from po_lines pl join pr_lines l on l.id=pl.pr_line_id where pl.po_id=p.id and l.pr_id=p_id);
  return jsonb_build_object('head',head,'lines',lines,'steps',steps,'events',events,'comments',comments,'pos',orders,'can_edit',pr_draft_editable(p_id),
    'can_submit',pr_draft_editable(p_id) and purchase_child_allowed('purchasing.pr_submit','create'),'can_decide',pr_can_decide(p_id),
    'can_cancel',doc.status in ('draft','pending','rejected') and (doc.requested_by=auth.uid() or has_perm('purchasing','edit')) and purchase_child_allowed('purchasing.pr','delete'));
end $$;
revoke all on function pr_detail(uuid) from public,anon;
grant execute on function pr_detail(uuid) to authenticated;

create function pr_action(p_id uuid,p_action text,p_expected_updated_at timestamptz,p_expected_step uuid default null,p_reason text default null) returns jsonb
language plpgsql security definer set search_path=public as $$
declare doc purchase_requests; step pr_approval_steps;
begin
  if auth.uid() is null or not has_perm('purchasing','view') then raise exception 'PR access denied'; end if;
  select * into doc from purchase_requests where id=p_id for update;
  if not found then raise exception 'PR not found'; end if;
  if p_expected_updated_at is null or doc.updated_at<>p_expected_updated_at then raise exception 'Document changed in another session. Reload before saving.'; end if;
  if p_action='submit' then
    if not purchase_child_allowed('purchasing.pr_submit','create') then raise exception 'PR submission denied'; end if;
    perform submit_pr(p_id);
  elsif p_action in ('approve','reject') then
    if not pr_can_decide(p_id) then raise exception 'PR approval denied'; end if;
    select * into step from pr_approval_steps where pr_id=p_id and round=(select max(round) from pr_approval_steps where pr_id=p_id) and status='pending' order by level limit 1 for update;
    if p_expected_step is null or step.id<>p_expected_step then raise exception 'Approval step changed'; end if;
    if p_action='reject' and nullif(btrim(p_reason),'') is null then raise exception 'Rejection reason required'; end if;
    update pr_approval_steps set status=case when p_action='approve' then 'approved' else 'rejected' end,decided_by=auth.uid(),decided_at=now(),comment=p_reason where id=step.id;
    if p_action='reject' then
      update pr_approval_steps set status='cancelled' where pr_id=p_id and round=step.round and status='pending';
      update purchase_requests set status='rejected',reject_reason=p_reason,updated_at=clock_timestamp() where id=p_id;
    elsif not exists(select 1 from pr_approval_steps where pr_id=p_id and round=step.round and status='pending') then
      update purchase_requests set status='approved',approved_by=auth.uid(),approved_at=now(),reject_reason=null,updated_at=clock_timestamp() where id=p_id;
    else
      update purchase_requests set updated_at=clock_timestamp() where id=p_id;
      insert into pr_events(pr_id,action,note) values(p_id,'approval_step',p_reason);
    end if;
    perform notify(doc.requested_by,case when p_action='reject' then 'PR bị từ chối' else 'PR đã được duyệt' end,doc.code||coalesce(' · '||p_reason,''),'/purchasing/pr/'||p_id);
  elsif p_action='cancel' then
    if doc.status not in ('draft','pending','rejected') or not (doc.requested_by=auth.uid() or has_perm('purchasing','edit')) or not purchase_child_allowed('purchasing.pr','delete') then raise exception 'PR cancellation denied'; end if;
    if nullif(btrim(p_reason),'') is null then raise exception 'Cancellation reason required'; end if;
    update purchase_requests set status='cancelled',cancel_reason=p_reason,updated_at=clock_timestamp() where id=p_id;
    update pr_approval_steps set status='cancelled' where pr_id=p_id and status='pending';
  else raise exception 'Invalid PR action'; end if;
  return pr_detail(p_id);
end $$;
revoke all on function pr_action(uuid,text,timestamptz,uuid,text) from public,anon;
grant execute on function pr_action(uuid,text,timestamptz,uuid,text) to authenticated;

-- Legacy approval endpoint supports only a single-level round. Multi-level
-- callers must supply the current step and document version through pr_action.
create or replace function decide_pr(p_id uuid,p_approve boolean,p_reason text default null) returns void
language plpgsql security definer set search_path=public as $$
declare step pr_approval_steps; version timestamptz;
begin
  select updated_at into version from purchase_requests where id=p_id for update;
  select * into step from pr_approval_steps where pr_id=p_id and round=(select max(round) from pr_approval_steps where pr_id=p_id) and status='pending' order by level limit 1;
  if (select count(*) from pr_approval_steps where pr_id=p_id and round=step.round)<>1 then raise exception 'Approval step required'; end if;
  perform pr_action(p_id,case when p_approve then 'approve' else 'reject' end,version,step.id,p_reason);
end $$;

create function pr_copy(p_id uuid) returns uuid
language plpgsql security definer set search_path=public as $$
declare src purchase_requests; newid uuid; l pr_lines; new_line uuid;
begin
  if auth.uid() is null or not has_perm('purchasing','create') or not purchase_child_allowed('purchasing.pr','create') then raise exception 'PR copy denied'; end if;
  select * into src from purchase_requests where id=p_id;
  if not found then raise exception 'PR not found'; end if;
  insert into purchase_requests(title,warehouse_id,need_date,priority,reason) values(src.title,src.warehouse_id,src.need_date,src.priority,src.reason) returning id into newid;
  for l in select * from pr_lines where pr_id=p_id loop
    insert into pr_lines(pr_id,material_id,free_name,free_unit,qty,note,estimated_unit_price,suggested_supplier_id)
      values(newid,l.material_id,l.free_name,l.free_unit,l.qty,l.note,l.estimated_unit_price,l.suggested_supplier_id) returning id into new_line;
    insert into pr_line_allocations(pr_line_id,project_id,qty) select new_line,project_id,qty from pr_line_allocations where pr_line_id=l.id;
  end loop;
  return newid;
end $$;
revoke all on function pr_copy(uuid) from public,anon;
grant execute on function pr_copy(uuid) to authenticated;

create or replace view purchase_requests_v with(security_invoker=true) as
select r.id,r.code,r.title,r.warehouse_id,r.need_date,r.priority,r.reason,r.status,r.requested_by,r.approved_by,r.approved_at,r.reject_reason,r.created_at,r.updated_at,
  w.name as warehouse_name,p.full_name as requested_by_name,
  coalesce((select round(100*sum(least(ordered_qty,qty))/nullif(sum(qty),0)) from pr_lines where pr_id=r.id),0) as progress_pct,
  (r.status in ('approved','ordering') and r.need_date<(now() at time zone 'Asia/Ho_Chi_Minh')::date) as overdue,
  pr_estimated_total(r.id) as estimated_total,pr_can_decide(r.id) as my_turn
from purchase_requests r left join warehouses w on w.id=r.warehouse_id left join profiles p on p.id=r.requested_by;
