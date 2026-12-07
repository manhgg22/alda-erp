-- Bind a decision to the step displayed by the client, including administrator decisions.
alter function po_action(uuid,text,text) rename to po_action_internal;
revoke all on function po_action_internal(uuid,text,text) from public,anon,authenticated;
create function po_action(p_id uuid,p_action text,p_comment text default null,p_expected_step uuid default null) returns jsonb
language plpgsql security definer set search_path=public as $$
declare step_id uuid;
begin
  if auth.uid() is null or not has_perm('purchasing','view') then raise exception 'PO access denied'; end if;
  perform 1 from purchase_orders where id=p_id for update;
  if not found then raise exception 'PO not found'; end if;
  if p_action in ('approve','reject') then
    select id into step_id from po_approval_steps where po_id=p_id and round=(select max(round) from po_approval_steps where po_id=p_id)
      and status='pending' order by level limit 1;
    if p_expected_step is null or step_id is distinct from p_expected_step then raise exception 'Approval step changed. Reload before deciding.'; end if;
  end if;
  return po_action_internal(p_id,p_action,p_comment);
end $$;
revoke all on function po_action(uuid,text,text,uuid) from public,anon;
grant execute on function po_action(uuid,text,text,uuid) to authenticated;
