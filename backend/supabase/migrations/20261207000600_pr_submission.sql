create or replace function submit_pr(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare doc purchase_requests;
begin
  -- Lock before validating lines so autosave and submission cannot interleave.
  select * into doc from purchase_requests where id = p_id for update;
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

create or replace view purchase_requests_v with (security_invoker = true) as
select r.*, w.name as warehouse_name, p.full_name as requested_by_name,
  coalesce((select round(100 * sum(least(ordered_qty, qty)) / nullif(sum(qty),0)) from pr_lines where pr_id = r.id), 0) as progress_pct,
  (r.status in ('approved','ordering') and r.need_date < (now() at time zone 'Asia/Ho_Chi_Minh')::date) as overdue,
  pr_estimated_total(r.id) as estimated_total,
  (r.status = 'pending' and has_perm('pr','approve')) as my_turn
from purchase_requests r
left join warehouses w on w.id = r.warehouse_id
left join profiles p on p.id = r.requested_by;
