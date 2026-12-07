-- Draft header, lines and project allocations commit as one unit.
alter table pr_lines add column estimated_unit_price numeric check (estimated_unit_price >= 0);
alter table pr_lines add column suggested_supplier_id uuid references partners(id);

create or replace view purchase_requests_v with (security_invoker = true) as
select r.*, w.name as warehouse_name, p.full_name as requested_by_name,
  coalesce((select round(100 * sum(least(ordered_qty, qty)) / nullif(sum(qty),0)) from pr_lines where pr_id = r.id), 0) as progress_pct,
  (r.status in ('approved','ordering') and r.need_date < (now() at time zone 'Asia/Ho_Chi_Minh')::date) as overdue,
  (select sum(qty * estimated_unit_price) from pr_lines where pr_id = r.id) as estimated_total
from purchase_requests r
left join warehouses w on w.id = r.warehouse_id
left join profiles p on p.id = r.requested_by;

create or replace function pr_draft_editable(p_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from purchase_requests r
    where r.id = p_id and r.status in ('draft','rejected') and my_role() <> 'none'
      and (r.requested_by = auth.uid() or has_perm('pr','edit')));
$$;

create or replace function save_pr_draft(p_id uuid, p_head jsonb, p_lines jsonb,
  p_expected_updated_at timestamptz default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  doc purchase_requests; item jsonb; allocation jsonb; line_id uuid;
  seen uuid[] := '{}'; amount numeric; allocated numeric; is_new boolean;
begin
  if auth.uid() is null or my_role() = 'none' then raise exception 'Authentication required'; end if;
  if p_id is null or jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'Invalid draft payload'; end if;
  if nullif(trim(p_head->>'title'),'') is null or nullif(p_head->>'warehouse_id','') is null
      or nullif(p_head->>'need_date','') is null then raise exception 'Title, warehouse and need date are required'; end if;

  select * into doc from purchase_requests where id = p_id for update;
  is_new := not found;
  if is_new then
    if not has_perm('pr','create') then raise exception 'PR creation denied'; end if;
    insert into purchase_requests(id,title,warehouse_id,need_date,requested_by)
      values(p_id, trim(p_head->>'title'), (p_head->>'warehouse_id')::uuid,
        (p_head->>'need_date')::date, auth.uid())
      on conflict(id) do nothing;
    is_new := found;
    select * into doc from purchase_requests where id = p_id for update;
  end if;
  if not pr_draft_editable(p_id) then raise exception 'PR is not an editable draft'; end if;
  if not is_new and (p_expected_updated_at is null or doc.updated_at <> p_expected_updated_at) then
    raise exception 'PR changed in another session. Reload before saving.';
  end if;

  for item in select value from jsonb_array_elements(p_lines) loop
    line_id := coalesce(nullif(item->>'id','')::uuid, gen_random_uuid());
    if line_id = any(seen) then raise exception 'Duplicate line identifier'; end if;
    if exists(select 1 from pr_lines where id = line_id and pr_id <> p_id) then raise exception 'Line belongs to another PR'; end if;
    seen := array_append(seen, line_id);
    amount := (item->>'qty')::numeric;
    if amount is null or amount <= 0 then raise exception 'Line quantity must be positive'; end if;
    if nullif(item->>'material_id','') is null and nullif(trim(item->>'free_name'),'') is null then
      raise exception 'Material or description required';
    end if;
    insert into pr_lines(id,pr_id,material_id,free_name,free_unit,qty,note,estimated_unit_price,suggested_supplier_id)
      values(line_id,p_id,nullif(item->>'material_id','')::uuid,nullif(trim(item->>'free_name'),''),
        item->>'free_unit',amount,item->>'note',nullif(item->>'estimated_unit_price','')::numeric,
        nullif(item->>'suggested_supplier_id','')::uuid)
      on conflict(id) do update set material_id = excluded.material_id, free_name = excluded.free_name,
        free_unit = excluded.free_unit, qty = excluded.qty, note = excluded.note,
        estimated_unit_price = excluded.estimated_unit_price, suggested_supplier_id = excluded.suggested_supplier_id;
    delete from pr_line_allocations where pr_line_id = line_id;
    allocated := 0;
    for allocation in select value from jsonb_array_elements(coalesce(item->'allocations','[]'::jsonb)) loop
      if (allocation->>'qty')::numeric <= 0 then raise exception 'Allocation quantity must be positive'; end if;
      allocated := allocated + (allocation->>'qty')::numeric;
      insert into pr_line_allocations(pr_line_id,project_id,qty)
        values(line_id,(allocation->>'project_id')::uuid,(allocation->>'qty')::numeric);
    end loop;
    if allocated > amount then raise exception 'Project allocations exceed line quantity'; end if;
  end loop;
  delete from pr_lines where pr_id = p_id and not(id = any(seen));
  update purchase_requests set title = trim(p_head->>'title'), warehouse_id = (p_head->>'warehouse_id')::uuid,
    need_date = (p_head->>'need_date')::date, priority = coalesce(p_head->>'priority','normal'),
    reason = nullif(p_head->>'reason',''), updated_at = clock_timestamp()
    where id = p_id returning * into doc;
  return to_jsonb(doc);
end;
$$;
revoke all on function save_pr_draft(uuid,jsonb,jsonb,timestamptz) from public, anon;
grant execute on function save_pr_draft(uuid,jsonb,jsonb,timestamptz) to authenticated;

-- The same draft boundary applies to direct table requests.
drop policy pr_lines_ins on pr_lines;
drop policy pr_lines_upd on pr_lines;
drop policy pr_lines_del on pr_lines;
create policy pr_lines_ins on pr_lines for insert with check (pr_draft_editable(pr_id));
create policy pr_lines_upd on pr_lines for update using (pr_draft_editable(pr_id)) with check (pr_draft_editable(pr_id));
create policy pr_lines_del on pr_lines for delete using (pr_draft_editable(pr_id));
drop policy pr_line_allocations_ins on pr_line_allocations;
drop policy pr_line_allocations_upd on pr_line_allocations;
drop policy pr_line_allocations_del on pr_line_allocations;
create policy pr_line_allocations_ins on pr_line_allocations for insert with check (
  exists(select 1 from pr_lines where id = pr_line_id and pr_draft_editable(pr_id)));
create policy pr_line_allocations_upd on pr_line_allocations for update using (
  exists(select 1 from pr_lines where id = pr_line_id and pr_draft_editable(pr_id))) with check (
  exists(select 1 from pr_lines where id = pr_line_id and pr_draft_editable(pr_id)));
create policy pr_line_allocations_del on pr_line_allocations for delete using (
  exists(select 1 from pr_lines where id = pr_line_id and pr_draft_editable(pr_id)));
