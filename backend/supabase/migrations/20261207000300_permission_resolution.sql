create or replace function permission_module(p_module text) returns text
language sql immutable as $$
  select case p_module
    when 'pr' then 'purchasing' when 'production' then 'projects'
    when 'cutting' then 'projects.cutting' when 'welding' then 'projects.welding'
    when 'catalog' then 'materials' when 'hr' then 'materials.employees'
    when 'stock' then 'warehouse.stock' when 'trace' then 'warehouse.trace'
    when 'stocktake' then 'warehouse.count' when 'warehouse_settings' then 'warehouse.settings'
    else p_module end;
$$;

create or replace function has_perm(p_module text, p_action text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare r text := my_role(); m text; a text; v boolean; seen text[];
begin
  if r = 'none' then return false; end if;
  if r = 'admin' then return true; end if;
  -- Preserve legacy role definitions for roles outside the observed audit scope.
  if r not in ('sales','purchasing','accountant','engineer','qc') then
    select allowed into v from user_perm_overrides where user_id = auth.uid() and module = p_module and action = p_action;
    if found then return v; end if;
    seen := '{}';
    while r is not null and not(r = any(seen)) loop
      seen := array_append(seen,r);
      select allowed into v from role_permissions where role_id = r and module = p_module and action = p_action;
      if found then return v; end if;
      select base_role into r from roles where id = r and active;
    end loop;
    return false;
  end if;
  m := permission_module(p_module);
  a := case p_action when 'edit' then 'update' else p_action end;
  -- A false child permission is authoritative; only missing children inherit.
  loop
    select allowed into v from user_perm_overrides
      where user_id = auth.uid() and permission_module(module) = m
        and (case action when 'edit' then 'update' else action end) = a;
    if found then return v; end if;
    select allowed into v from role_permissions
      where role_id = my_role() and permission_module(module) = m
        and (case action when 'edit' then 'update' else action end) = a;
    if found then return v; end if;
    if position('.' in m) = 0 then return false; end if;
    m := regexp_replace(m, '\.[^.]+$', '');
  end loop;
end;
$$;

create or replace function my_permissions() returns table(module text, action text)
language sql stable security definer set search_path = public as $$
  with modules as (
    select distinct rp.module from role_permissions rp
    union select distinct o.module from user_perm_overrides o where o.user_id = auth.uid()
    union select unnest(array['dashboard','my_work','chat','comms','sales','pr','purchasing',
      'production','cutting','welding','catalog','hr','stock','trace','stocktake','warehouse_settings',
      'warehouse.in','warehouse.out','warehouse.transfer','warehouse.stock','warehouse.trace','warehouse.count','warehouse.settings',
      'materials.items','materials.products','materials.partners','materials.suppliers','materials.bom','materials.employees',
      'projects.issues','projects.templates','projects.cutting','projects.welding','prices','reports','rpt_purchasing','rpt_stock','rpt_projects'])
  ), actions as (select unnest(array['view','create','edit','update','delete','approve','export','view_sensitive']) action)
  select m.module,a.action from modules m cross join actions a where has_perm(m.module,a.action);
$$;

select _std_policies('materials','materials.items');
select _std_policies('products','materials.products');
select _std_policies('bom','materials.bom');
select _std_policies('bom_templates','materials.bom');
select _std_policies('bom_items','materials.bom');
select _std_policies('progress_templates','projects.templates');
select _std_policies('progress_template_steps','projects.templates');
select _std_policies('project_issues','projects.issues');
drop policy partners_ins on partners;
drop policy partners_upd on partners;
drop policy partners_del on partners;
create policy partners_ins on partners for insert with check (has_perm('materials.partners','create'));
create policy partners_upd on partners for update using (has_perm('materials.partners','edit')) with check (has_perm('materials.partners','edit'));
create policy partners_del on partners for delete using (has_perm('materials.partners','delete'));

-- Ownership cannot be reassigned through an unrestricted header update.
create or replace function protect_pr_header() returns trigger
language plpgsql as $$
begin
  if current_user in ('anon','authenticated') then
    if tg_op = 'INSERT' then
      if new.requested_by is distinct from auth.uid() or new.status <> 'draft' or new.approved_by is not null or new.approved_at is not null then
        raise exception 'Use PR workflow for state changes';
      end if;
    elsif new.requested_by is distinct from old.requested_by or new.status is distinct from old.status
       or new.approved_by is distinct from old.approved_by or new.approved_at is distinct from old.approved_at
       or old.status not in ('draft','rejected') then
      raise exception 'Use PR workflow for state changes';
    end if;
  end if;
  return new;
end;
$$;
create trigger pr_header_workflow before insert or update on purchase_requests for each row execute function protect_pr_header();
