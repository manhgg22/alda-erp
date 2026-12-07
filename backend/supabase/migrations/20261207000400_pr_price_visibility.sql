-- Price permissions apply at the data boundary, including direct REST requests.
create view pr_lines_v as
select l.id,l.pr_id,l.material_id,l.free_name,l.free_unit,l.qty,l.ordered_qty,l.received_qty,l.note,
  case when has_perm('prices','view') then l.estimated_unit_price end as estimated_unit_price,
  l.suggested_supplier_id
from pr_lines l join purchase_requests r on r.id = l.pr_id
where my_role() <> 'none' and (has_perm('pr','view') or r.requested_by = auth.uid());
grant select on pr_lines_v to authenticated;
revoke select on pr_lines from authenticated, anon;
grant select(id,pr_id,material_id,free_name,free_unit,qty,ordered_qty,received_qty,note,suggested_supplier_id)
  on pr_lines to authenticated;

create or replace function pr_estimated_total(p_id uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select sum(l.qty * l.estimated_unit_price) from pr_lines l
  join purchase_requests r on r.id = l.pr_id
  where r.id = p_id and has_perm('prices','view')
    and (has_perm('pr','view') or r.requested_by = auth.uid());
$$;
create or replace view purchase_requests_v with (security_invoker = true) as
select r.*, w.name as warehouse_name, p.full_name as requested_by_name,
  coalesce((select round(100 * sum(least(ordered_qty, qty)) / nullif(sum(qty),0)) from pr_lines where pr_id = r.id), 0) as progress_pct,
  (r.status in ('approved','ordering') and r.need_date < (now() at time zone 'Asia/Ho_Chi_Minh')::date) as overdue,
  pr_estimated_total(r.id) as estimated_total
from purchase_requests r
left join warehouses w on w.id = r.warehouse_id
left join profiles p on p.id = r.requested_by;

-- Keep hidden existing estimates when a permitted non-price user edits quantities.
do $$
declare definition text;
begin
  select pg_get_functiondef('save_pr_draft(uuid,jsonb,jsonb,timestamp with time zone)'::regprocedure) into definition;
  if position('estimated_unit_price = excluded.estimated_unit_price' in definition) = 0 then
    raise exception 'Unexpected draft function definition';
  end if;
  definition := replace(definition, 'amount := (item->>''qty'')::numeric;',
    'if not has_perm(''prices'',''view'') and nullif(item->>''estimated_unit_price'','''') is not null then
       raise exception ''Price editing denied'';
     end if;
     amount := (item->>''qty'')::numeric;');
  definition := replace(definition, 'estimated_unit_price = excluded.estimated_unit_price',
    'estimated_unit_price = case when has_perm(''prices'',''view'') then excluded.estimated_unit_price else pr_lines.estimated_unit_price end');
  execute definition;
end;
$$;

create or replace function protect_pr_estimate() returns trigger language plpgsql as $$
begin
  if current_user in ('anon','authenticated') and not has_perm('prices','view') then
    if (tg_op = 'INSERT' and new.estimated_unit_price is not null)
       or (tg_op = 'UPDATE' and new.estimated_unit_price is distinct from old.estimated_unit_price) then
      raise exception 'Price editing denied';
    end if;
  end if;
  return new;
end;
$$;
create trigger pr_estimate_permission before insert or update on pr_lines for each row execute function protect_pr_estimate();
