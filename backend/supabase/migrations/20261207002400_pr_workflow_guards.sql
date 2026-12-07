create or replace function submit_pr(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare doc purchase_requests;
begin
  -- Lock before validating lines so autosave and submission cannot interleave.
  select * into doc from purchase_requests where id = p_id for update;
  if not purchase_child_allowed('purchasing.pr_submit','create') then raise exception 'PR submission denied'; end if;
  if doc.id is null or not pr_draft_editable(p_id) then raise exception 'PR is not an editable draft'; end if;
  if not exists(select 1 from pr_lines where pr_id = p_id) then raise exception 'PR chưa có dòng vật tư'; end if;
  update purchase_requests set status = 'pending', updated_at = clock_timestamp() where id = p_id;
  perform notify(p.id, 'PR chờ duyệt', doc.code || ' · ' || doc.title, '/purchasing/pr/' || p_id)
  from profiles p where p.active and (
    p.role_id = 'admin' or coalesce(
      (select o.allowed from user_perm_overrides o where o.user_id = p.id
        and permission_module(o.module) = 'purchasing' and o.action = 'approve' limit 1),
      (select rp.allowed from role_permissions rp where rp.role_id = p.role_id
        and permission_module(rp.module) = 'purchasing' and rp.action = 'approve' limit 1), false));
end;
$$;
revoke all on function submit_pr(uuid) from public, anon;
grant execute on function submit_pr(uuid) to authenticated;


alter function save_pr_draft(uuid,jsonb,jsonb,timestamptz) rename to save_pr_draft_internal;
revoke all on function save_pr_draft_internal(uuid,jsonb,jsonb,timestamptz) from public,anon,authenticated;
create function save_pr_draft(p_id uuid,p_head jsonb,p_lines jsonb,p_expected_updated_at timestamptz default null) returns jsonb
language plpgsql security definer set search_path=public as $$
begin
  if not exists(select 1 from purchase_requests where id=p_id) and not purchase_child_allowed('purchasing.pr','create') then raise exception 'PR creation denied'; end if;
  return save_pr_draft_internal(p_id,p_head,p_lines,p_expected_updated_at);
end $$;
revoke all on function save_pr_draft(uuid,jsonb,jsonb,timestamptz) from public,anon;
grant execute on function save_pr_draft(uuid,jsonb,jsonb,timestamptz) to authenticated;

-- Existing pending requests predate the approval-step trigger.
insert into pr_approval_steps(pr_id,round,level,role_id)
select p.id,1,1,'purchasing' from purchase_requests p where p.status='pending' and not exists(select 1 from pr_approval_steps where pr_id=p.id);
insert into pr_approval_steps(pr_id,round,level,role_id)
select p.id,1,2,'admin' from purchase_requests p where p.status='pending' and
  (select coalesce(sum(qty*estimated_unit_price),0) from pr_lines where pr_id=p.id)>=20000000
  and exists(select 1 from pr_approval_steps where pr_id=p.id and round=1 and level=1 and status='pending')
  and not exists(select 1 from pr_approval_steps where pr_id=p.id and level=2);
create or replace function pr_action(p_id uuid,p_action text,p_expected_updated_at timestamptz,p_expected_step uuid default null,p_reason text default null) returns jsonb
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
    perform notify(doc.requested_by,case when p_action='reject' then 'PR bị từ chối' when exists(select 1 from pr_approval_steps where pr_id=p_id and round=step.round and status='pending') then 'PR đã duyệt một cấp' else 'PR đã được duyệt' end,doc.code||coalesce(' · '||p_reason,''),'/purchasing/pr/'||p_id);
  if p_action='approve' then
      perform notify(p.id,'PR chờ duyệt',doc.code||' · '||doc.title,'/purchasing/pr/'||p_id)
      from profiles p where p.active and p.role_id=(select role_id from pr_approval_steps where pr_id=p_id and round=step.round and status='pending' order by level limit 1)
        and (p.role_id='admin' or coalesce((select allowed from user_perm_overrides where user_id=p.id and module='purchasing' and action='approve'),
          (select allowed from role_permissions where role_id=p.role_id and module='purchasing' and action='approve'),false));
    end if;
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


alter table quote_selection_requests drop constraint quote_selection_requests_pr_id_fkey;
alter table quote_selection_requests add constraint quote_selection_requests_pr_id_fkey foreign key(pr_id) references purchase_requests(id) on delete cascade;

drop policy pr_files_insert on pr_files;
create policy pr_files_insert on pr_files for insert to authenticated with check(has_perm('purchasing','edit') and uploaded_by=auth.uid()
  and (category='general' or has_perm('prices','view')) and split_part(path,'/',1)=auth.uid()::text and split_part(path,'/',2)=pr_id::text
  and (line_id is null or exists(select 1 from pr_lines l where l.id=pr_files.line_id and l.pr_id=pr_files.pr_id)));
