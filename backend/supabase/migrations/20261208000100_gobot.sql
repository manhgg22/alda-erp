-- 0043 — GoBot (bot chị Hương): mốc đơn hàng T0–T9 + hàm đọc chỉ-đọc cho bot
--
-- Không tạo bảng mới: T0–T9 là một "mẫu tiến độ" (progress_templates) và mỗi đơn lưu
-- mốc của mình trong project_steps (bảng Gantt sẵn có của alda-b2m).
-- Bot chỉ gọi các hàm gobot_* dưới đây; hàm trả về đúng những trường cần trả lời,
-- KHÔNG trả SĐT / MST / người liên hệ của khách (trường nhạy cảm).
--
-- Ai được gọi:
--   * người dùng web có quyền production.view (qua PostgREST, RLS/has_perm như thường)
--   * role đăng nhập riêng `gobot` (service Zalo) — role này tạo bằng script cục bộ
--     gobot/scripts/setup-db.ts, KHÔNG tạo trong migration (mật khẩu nằm ở gobot/.env).

-- ---------- Mẫu tiến độ T0–T9 ----------
insert into progress_templates (id, name, note)
select 'a1da0000-0000-4000-8000-000000000010', 'Mốc đơn hàng T0–T9',
       'Luồng chuẩn ALDA: hỏi hàng → báo giá → ký HĐ → bản vẽ → khách duyệt → BOM → đặt mua → về kho → gia công → thử áp & giao'
where not exists (select 1 from progress_templates where id = 'a1da0000-0000-4000-8000-000000000010');

insert into progress_template_steps (template_id, seq, name, weight)
select 'a1da0000-0000-4000-8000-000000000010', s.seq, s.name, s.weight
from (values
  (0, 'T0 · Tiếp nhận yêu cầu', 0.5),
  (1, 'T1 · Báo giá',            1),
  (2, 'T2 · Ký hợp đồng',        0.5),
  (3, 'T3 · Bản vẽ',             1.5),
  (4, 'T4 · Khách duyệt bản vẽ', 0.5),
  (5, 'T5 · BOM',                1),
  (6, 'T6 · Đặt mua vật tư',     1),
  (7, 'T7 · Vật tư về kho',      1),
  (8, 'T8 · Gia công',           4),
  (9, 'T9 · Thử áp & giao hàng', 1)
) as s(seq, name, weight)
where not exists (
  select 1 from progress_template_steps
  where template_id = 'a1da0000-0000-4000-8000-000000000010' and seq = s.seq);

-- ---------- Quyền gọi ----------
create or replace function gobot_can_read() returns boolean
language sql stable security definer set search_path = public as $$
  select session_user = 'gobot' or has_perm('production', 'view');
$$;

-- Tên khách: cùng luật hiển thị như partners_v (catalog/sales/purchasing view), hoặc service bot.
create or replace function gobot_can_see_customer() returns boolean
language sql stable security definer set search_path = public as $$
  select session_user = 'gobot' or has_perm('catalog', 'view') or has_perm('sales', 'view') or has_perm('purchasing', 'view');
$$;

create or replace function gobot_today() returns date
language sql stable as $$ select (now() at time zone 'Asia/Ho_Chi_Minh')::date $$;

create or replace function gobot_status_label(p_status text) returns text
language sql immutable as $$
  select case p_status
    when 'planning'     then 'Lập kế hoạch'
    when 'waiting_tech' then 'Chờ kỹ thuật'
    when 'producing'    then 'Đang sản xuất'
    when 'blocked'      then 'Đang vướng'
    when 'paused'       then 'Tạm dừng'
    when 'done'         then 'Hoàn thành'
    when 'cancelled'    then 'Đã huỷ'
    else p_status end
$$;

-- ---------- "Đơn X đến đâu?" ----------
create or replace function gobot_order_status(p_code text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_today date := gobot_today();
  p record;
  v_steps jsonb;
  v_current jsonb;
  v_next jsonb;
  v_issues jsonb;
begin
  if not gobot_can_read() then raise exception 'Không có quyền xem tiến độ đơn hàng'; end if;

  -- tên khách lấy thẳng từ partners (chỉ cột name); partners_v lọc theo quyền người dùng web
  select pv.id, pv.code, pv.name, case when gobot_can_see_customer() then c.name end as customer_name, pv.product_name, pv.qty, pv.delivered_qty,
         pv.due_date, pv.status, pv.situation, pv.owner_name, pv.progress_pct, pv.overdue
    into p
    from projects_v pv
    left join partners c on c.id = pv.customer_id
   where upper(pv.code) = upper(trim(p_code));
  if not found then return null; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'seq', s.seq, 'name', s.name, 'progress', s.progress,
           'plan_end', s.plan_end, 'actual_start', s.actual_start, 'actual_end', s.actual_end,
           'late', (s.progress < 100 and s.plan_end < v_today),
           'days_late', case when s.progress < 100 and s.plan_end < v_today then v_today - s.plan_end end
         ) order by s.seq), '[]'::jsonb)
    into v_steps
    from project_steps s where s.project_id = p.id;

  select x into v_current from jsonb_array_elements(v_steps) x
   where (x->>'progress')::numeric < 100 order by (x->>'seq')::int limit 1;
  select x into v_next from jsonb_array_elements(v_steps) x
   where (x->>'progress')::numeric = 0 and (x->>'seq')::int > coalesce((v_current->>'seq')::int, 99)
   order by (x->>'seq')::int limit 1;

  select coalesce(jsonb_agg(jsonb_build_object('title', i.title, 'kind', i.kind, 'severity', i.severity)
                            order by i.created_at desc), '[]'::jsonb)
    into v_issues
    from project_issues i where i.project_id = p.id and i.status in ('open', 'in_progress');

  return jsonb_build_object(
    'code', p.code, 'name', p.name, 'customer', p.customer_name, 'product', p.product_name,
    'qty', p.qty, 'delivered_qty', p.delivered_qty,
    'due_date', p.due_date,
    'days_to_due', case when p.due_date is not null then p.due_date - v_today end,
    'overdue', coalesce(p.overdue, false),
    'status', p.status, 'status_label', gobot_status_label(p.status),
    'situation', p.situation, 'owner', p.owner_name,
    'progress_pct', p.progress_pct,
    'current_step', v_current, 'next_step', v_next,
    'steps', v_steps, 'open_issues', v_issues,
    'as_of', v_today);
end $$;

-- ---------- "Hôm nay đơn nào trễ?" ----------
-- Trễ = quá hạn giao (due_date < hôm nay, chưa xong) HOẶC có mốc quá hạn kế hoạch mà chưa xong.
create or replace function gobot_late_orders(p_date date default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_today date := coalesce(p_date, gobot_today());
begin
  if not gobot_can_read() then raise exception 'Không có quyền xem tiến độ đơn hàng'; end if;
  return coalesce((
    select jsonb_agg(r order by (r->>'max_days_late')::int desc, r->>'code')
    from (
      select jsonb_build_object(
        'code', p.code, 'name', p.name, 'customer', case when gobot_can_see_customer() then c.name end,
        'due_date', p.due_date,
        'status_label', gobot_status_label(p.status),
        'delivery_overdue_days', case when p.due_date < v_today then v_today - p.due_date end,
        'late_steps', coalesce((
          select jsonb_agg(jsonb_build_object('name', s.name, 'plan_end', s.plan_end,
                                              'days_late', v_today - s.plan_end, 'progress', s.progress)
                           order by s.seq)
            from project_steps s
           where s.project_id = p.id and s.progress < 100 and s.plan_end < v_today), '[]'::jsonb),
        'max_days_late', greatest(
          coalesce(case when p.due_date < v_today then v_today - p.due_date end, 0),
          coalesce((select max(v_today - s.plan_end) from project_steps s
                     where s.project_id = p.id and s.progress < 100 and s.plan_end < v_today), 0))
      ) as r
      from projects p
      left join partners c on c.id = p.customer_id
      where p.status not in ('done', 'cancelled')
        and (p.due_date < v_today or exists (
              select 1 from project_steps s
               where s.project_id = p.id and s.progress < 100 and s.plan_end < v_today))
    ) q), '[]'::jsonb);
end $$;

-- ---------- "Tóm tắt tuần" ----------
create or replace function gobot_weekly_summary(p_date date default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_today date := coalesce(p_date, gobot_today());
  v_from date := date_trunc('week', v_today)::date;          -- thứ Hai
  v_to date := v_from + 6;
begin
  if not gobot_can_read() then raise exception 'Không có quyền xem tiến độ đơn hàng'; end if;
  return jsonb_build_object(
    'week_from', v_from, 'week_to', v_to, 'as_of', v_today,
    'active_orders', (select count(*) from projects where status not in ('done', 'cancelled')),
    'new_orders', coalesce((select jsonb_agg(jsonb_build_object('code', code, 'name', name) order by code)
                              from projects where (created_at at time zone 'Asia/Ho_Chi_Minh')::date between v_from and v_to), '[]'::jsonb),
    'steps_done', coalesce((select jsonb_agg(jsonb_build_object('code', p.code, 'step', s.name, 'date', s.actual_end)
                                             order by s.actual_end, p.code)
                              from project_steps s join projects p on p.id = s.project_id
                             where s.actual_end between v_from and v_to), '[]'::jsonb),
    'completed_orders', coalesce((select jsonb_agg(jsonb_build_object('code', p.code, 'name', p.name) order by p.code)
                                    from projects p
                                   where p.status = 'done'
                                     and (select max(s.actual_end) from project_steps s where s.project_id = p.id) between v_from and v_to), '[]'::jsonb),
    'late_orders', gobot_late_orders(v_today),
    'due_next_7d', coalesce((select jsonb_agg(jsonb_build_object('code', code, 'name', name, 'due_date', due_date) order by due_date)
                               from projects
                              where status not in ('done', 'cancelled')
                                and due_date between v_today and v_today + 7), '[]'::jsonb),
    'open_issues', (select count(*) from project_issues i join projects p on p.id = i.project_id
                     where i.status in ('open', 'in_progress') and p.status not in ('done', 'cancelled')));
end $$;

-- ---------- Danh sách đơn đang chạy ----------
create or replace function gobot_active_orders() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not gobot_can_read() then raise exception 'Không có quyền xem tiến độ đơn hàng'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'code', pv.code, 'name', pv.name, 'due_date', pv.due_date,
             'progress_pct', pv.progress_pct, 'overdue', pv.overdue,
             'current_step', (select s.name from project_steps s
                               where s.project_id = pv.id and s.progress < 100 order by s.seq limit 1))
           order by pv.due_date nulls last, pv.code)
      from projects_v pv where pv.status not in ('done', 'cancelled')), '[]'::jsonb);
end $$;

revoke all on function gobot_order_status(text)   from public, anon;
revoke all on function gobot_late_orders(date)    from public, anon;
revoke all on function gobot_weekly_summary(date) from public, anon;
revoke all on function gobot_active_orders()      from public, anon;
grant execute on function gobot_order_status(text)   to authenticated;
grant execute on function gobot_late_orders(date)    to authenticated;
grant execute on function gobot_weekly_summary(date) to authenticated;
grant execute on function gobot_active_orders()      to authenticated;
