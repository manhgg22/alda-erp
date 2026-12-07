create function pr_can_submit(p_id uuid) returns boolean
language sql stable security definer set search_path=public as $$
  select auth.uid() is not null and has_perm('purchasing','create')
    and purchase_child_allowed('purchasing.pr','create') and purchase_child_allowed('purchasing.pr_submit','create')
    and exists(select 1 from purchase_requests where id=p_id and status in ('draft','rejected') and (requested_by=auth.uid() or my_role()='admin'));
$$;
revoke all on function pr_can_submit(uuid) from public,anon;
grant execute on function pr_can_submit(uuid) to authenticated;

create or replace function pr_draft_editable(p_id uuid) returns boolean
language sql stable security definer set search_path=public as $$
  select auth.uid() is not null and has_perm('purchasing','create')
    and purchase_child_allowed('purchasing.pr','create') and purchase_child_allowed('purchasing.pr','update')
    and exists(select 1 from purchase_requests where id=p_id and status in ('draft','rejected') and (requested_by=auth.uid() or my_role()='admin'));
$$;

drop policy purchase_requests_ins on purchase_requests;
create policy purchase_requests_ins on purchase_requests for insert to authenticated
  with check(has_perm('purchasing','create') and purchase_child_allowed('purchasing.pr','create') and requested_by=auth.uid());
drop policy purchase_requests_upd on purchase_requests;
create policy purchase_requests_upd on purchase_requests for update to authenticated
  using(pr_draft_editable(id)) with check(pr_draft_editable(id));

create function pr_notify_next(p_id uuid) returns void
language plpgsql security definer set search_path=public as $$
declare step pr_approval_steps; doc purchase_requests;
begin
  select * into doc from purchase_requests where id=p_id;
  select * into step from pr_approval_steps where pr_id=p_id and round=(select max(round) from pr_approval_steps where pr_id=p_id)
    and status='pending' order by level limit 1;
  if not found then return; end if;
  perform notify(p.id,'PR chờ duyệt',doc.code||' · '||doc.title,'/purchasing/pr/'||p_id)
    from profiles p where p.active and (p.role_id='admin' or p.role_id=step.role_id)
    and (p.role_id='admin' or coalesce((select allowed from user_perm_overrides where user_id=p.id and module='purchasing' and action='approve'),
      (select allowed from role_permissions where role_id=p.role_id and module='purchasing' and action='approve'),false));
end $$;
revoke all on function pr_notify_next(uuid) from public,anon,authenticated;

create or replace function submit_pr(p_id uuid) returns void
language plpgsql security definer set search_path=public as $$
begin
  perform 1 from purchase_requests where id=p_id for update;
  if not pr_can_submit(p_id) then raise exception 'PR submission denied'; end if;
  if not exists(select 1 from pr_lines where pr_id=p_id) then raise exception 'PR chưa có dòng vật tư'; end if;
  update purchase_requests set status='pending',updated_at=clock_timestamp() where id=p_id;
  perform pr_notify_next(p_id);
end $$;

-- Reference approval_rule_steps selects project_mgr for allocated PRs. The
-- existing local qc fixture maps to that observed role (migration 000200).
create or replace function pr_workflow_event() returns trigger
language plpgsql security definer set search_path=public as $$
declare amount numeric; next_round integer; project_request boolean;
begin
  if tg_op='UPDATE' and new.status=old.status then return new; end if;
  if new.status='pending' then
    select coalesce(sum(qty*estimated_unit_price),0) into amount from pr_lines where pr_id=new.id;
    select exists(select 1 from pr_line_allocations a join pr_lines l on l.id=a.pr_line_id where l.pr_id=new.id) into project_request;
    select coalesce(max(round),0)+1 into next_round from pr_approval_steps where pr_id=new.id;
    insert into pr_approval_steps(pr_id,round,level,role_id) values(new.id,next_round,1,case when project_request then 'qc' else 'purchasing' end);
    if amount>=20000000 then insert into pr_approval_steps(pr_id,round,level,role_id) values(new.id,next_round,2,'admin'); end if;
  end if;
  insert into pr_events(pr_id,action,note) values(new.id,case when tg_op='INSERT' then 'created' else new.status end,
    case when new.status='cancelled' then new.cancel_reason when new.status='rejected' then new.reject_reason end);
  return new;
end $$;

alter function pr_detail(uuid) rename to pr_detail_internal;
revoke all on function pr_detail_internal(uuid) from public,anon,authenticated;
create function pr_detail(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare result jsonb; status text; quotes integer;
begin
  result:=pr_detail_internal(p_id); status:=result->'head'->>'status';
  select count(*) into quotes from quotation_pr_links l join quotations q on q.id=l.quotation_id where l.pr_id=p_id and q.status<>'cancelled';
  return result||jsonb_build_object('can_submit',pr_can_submit(p_id),
    'can_copy',has_perm('purchasing','create') and purchase_child_allowed('purchasing.pr','create'),
    'can_order',status in ('approved','ordering') and has_perm('purchasing','edit') and has_perm('prices','view') and purchase_child_allowed('purchasing.po','update'),
    'quote_count',case when has_perm('prices','view') then quotes end);
end $$;
revoke all on function pr_detail(uuid) from public,anon;
grant execute on function pr_detail(uuid) to authenticated;
