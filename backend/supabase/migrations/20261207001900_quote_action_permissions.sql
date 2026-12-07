-- The original cv(child, action) checks explicit child denials independently
-- of the parent delete flag. Broad purchasing/price access is still required.
create function quote_can(p_action text) returns boolean
language plpgsql stable security definer set search_path=public as $$
declare allowed_action boolean; a text:=case p_action when 'edit' then 'update' else p_action end;
begin
  if auth.uid() is null or not has_perm('purchasing','view') or not has_perm('prices','view') or not has_perm('purchasing','edit') then return false; end if;
  if my_role()='admin' then return true; end if;
  select allowed into allowed_action from user_perm_overrides where user_id=auth.uid() and module='purchasing.quotes' and action=a;
  if found then return allowed_action; end if;
  select allowed into allowed_action from role_permissions where role_id=my_role() and module='purchasing.quotes' and action=a;
  return coalesce(allowed_action,true);
end $$;
revoke all on function quote_can(text) from public,anon;
grant execute on function quote_can(text) to authenticated;

alter function quote_action(uuid,text,timestamptz,jsonb) rename to quote_action_internal;
revoke all on function quote_action_internal(uuid,text,timestamptz,jsonb) from public,anon,authenticated;

-- Replace guards inside the private implementation, preserving action locking.
do $$
declare definition text;
begin
  select pg_get_functiondef('quote_action_internal(uuid,text,timestamptz,jsonb)'::regprocedure) into definition;
  definition:=replace(definition, 'not has_perm(''purchasing.quotes'',''edit'')','not quote_can(''update'')');
  definition:=replace(definition, 'not has_perm(''purchasing.quotes'',''delete'')','not quote_can(''delete'')');
  execute definition;
end $$;
create function quote_action(p_id uuid,p_action text,p_expected_updated_at timestamptz,p_payload jsonb default '{}') returns jsonb
language sql security definer set search_path=public as $$
  select quote_action_internal(p_id,p_action,p_expected_updated_at,p_payload);
$$;
revoke all on function quote_action(uuid,text,timestamptz,jsonb) from public,anon;
grant execute on function quote_action(uuid,text,timestamptz,jsonb) to authenticated;

alter function purchase_document_get(text,uuid) rename to purchase_document_get_links;
revoke all on function purchase_document_get_links(text,uuid) from public,anon,authenticated;
create function purchase_document_get(p_kind text,p_id uuid) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare result jsonb;
begin
  result:=purchase_document_get_links(p_kind,p_id);
  if p_kind='quote' then result:=result||jsonb_build_object('can_edit',quote_can('update'),'can_cancel',quote_can('delete'));
  end if;
  return result;
end $$;
revoke all on function purchase_document_get(text,uuid) from public,anon;
grant execute on function purchase_document_get(text,uuid) to authenticated;
