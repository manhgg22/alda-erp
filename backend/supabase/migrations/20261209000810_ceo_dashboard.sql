-- 0081 — HẠNG MỤC 9: DASHBOARD CEO — một RPC tổng hợp toàn công ty theo luồng đơn hàng
--
-- ceo_dashboard() trả về MỘT jsonb (màn hình chỉ gọi một lần). Mỗi khối được bọc riêng:
-- khối nào lỗi thì chỉ khối đó có {"error": "..."} — giao diện bỏ qua ô số liệu đó, không hỏng cả trang.
-- Khối Chất lượng / Tài chính DÒ bảng của module khác bằng to_regclass (xem ceo_probe_*): chưa có bảng → available=false.
-- Quyền: module `ceo_dashboard` (admin mặc định; cấp thêm bằng role_permissions / user_perm_overrides).

-- ============ Phân quyền ============
-- (admin có toàn quyền ngầm; không cấp mặc định cho role nào khác)

-- ============ Hàm dò bảng của module khác (an toàn với mọi cấu trúc cột) ============
-- Đếm / cộng theo khoá JSON của dòng (to_jsonb) → không phụ thuộc tên cột cố định.
create or replace function ceo_first_table(p_names text[]) returns text
language plpgsql stable as $$
declare n text;
begin
  foreach n in array p_names loop
    if to_regclass('public.' || n) is not null then return n; end if;
  end loop;
  return null;
end $$;

-- Khối CHẤT LƯỢNG
create or replace function ceo_quality(p_today date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  res jsonb := '{}'::jsonb; t_insp text; t_ncr text; v jsonb;
  v_weld_pass int; v_weld_total int; v_pass int; v_total int; v_open int;
begin
  -- Mối hàn (đã có sẵn): tỷ lệ đạt
  select count(*) filter (where result = 'pass'), count(*) filter (where result in ('pass','fail','repair'))
    into v_weld_pass, v_weld_total from welds;
  res := res || jsonb_build_object('weld_pass', v_weld_pass, 'weld_total', v_weld_total,
    'weld_pass_rate', case when v_weld_total > 0 then round(100.0 * v_weld_pass / v_weld_total, 1) end);

  -- Phiếu kiểm của module QC (nếu đã có)
  t_insp := ceo_first_table(array['qc_inspections','qc_inspection']);
  if t_insp is not null then
    begin
      execute format($q$select count(*) filter (where lower(coalesce(to_jsonb(q)->>'result','')) in ('pass','passed','ok')),
                             count(*) filter (where lower(coalesce(to_jsonb(q)->>'result','')) in ('pass','passed','ok','fail','failed'))
                        from %I q$q$, t_insp) into v_pass, v_total;
      res := res || jsonb_build_object('qc_available', true, 'qc_pass', v_pass, 'qc_total', v_total,
        'qc_pass_rate', case when v_total > 0 then round(100.0 * v_pass / v_total, 1) end);
    exception when others then res := res || jsonb_build_object('qc_available', false, 'qc_error', sqlerrm);
    end;
  else
    res := res || jsonb_build_object('qc_available', false);
  end if;

  -- NCR đang mở: bảng NCR của QC; chưa có thì lấy "lỗi" mở trong project_issues
  t_ncr := ceo_first_table(array['qc_ncr','qc_ncrs','ncr','ncrs','qc_nonconformities','nonconformities']);
  if t_ncr is not null then
    begin
      execute format($q$select count(*) filter (where lower(coalesce(to_jsonb(n)->>'status','open')) not in ('closed','done','resolved','cancelled','rejected')),
          coalesce(jsonb_agg(jsonb_build_object('code', coalesce(to_jsonb(n)->>'code', left(n.id::text, 8)),
              'project_code', (select code from projects where id::text = to_jsonb(n)->>'project_id'),
              'title', coalesce(to_jsonb(n)->>'title', to_jsonb(n)->>'description', to_jsonb(n)->>'defect', ''),
              'status', to_jsonb(n)->>'status', 'severity', to_jsonb(n)->>'severity')
              order by n.id) filter (where lower(coalesce(to_jsonb(n)->>'status','open')) not in ('closed','done','resolved','cancelled','rejected')), '[]'::jsonb)
        from %I n$q$, t_ncr) into v_open, v;
      res := res || jsonb_build_object('ncr_source', t_ncr, 'ncr_open', v_open, 'ncr_list', coalesce(v, '[]'::jsonb));
    exception when others then t_ncr := null;
    end;
  end if;
  if t_ncr is null then
    select count(*), coalesce(jsonb_agg(jsonb_build_object('code', null, 'project_code', pj.code, 'title', i.title,
             'status', i.status, 'severity', i.severity) order by i.created_at desc), '[]'::jsonb)
      into v_open, v
      from project_issues i join projects pj on pj.id = i.project_id
     where i.kind = 'defect' and i.status in ('open','in_progress');
    res := res || jsonb_build_object('ncr_source', 'project_issues', 'ncr_open', v_open, 'ncr_list', v);
  end if;
  return res;
end $$;

-- Khối TÀI CHÍNH: dùng bảng của module Tài chính nếu đã có; chưa có thì lấy giá trị đơn / hợp đồng làm số tạm
create or replace function ceo_finance(p_today date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  res jsonb := '{}'::jsonb; t_ar text; t_ap text; t_pl text; v jsonb;
  k_total text := 'grand_total'; v_rev numeric; v_ar numeric; v_ar_over numeric; v_ap numeric; v_ap_over numeric;
begin
  -- Phải thu: hoá đơn bán còn nợ
  t_ar := ceo_first_table(array['fin_sales_invoices','sales_invoices','invoices','ar_invoices']);
  if t_ar is not null then
    begin
      execute format($q$select coalesce(sum(coalesce((to_jsonb(i)->>'grand_total')::numeric,(to_jsonb(i)->>'total')::numeric,(to_jsonb(i)->>'amount')::numeric,0))
                    filter (where lower(coalesce(to_jsonb(i)->>'status','')) not in ('cancelled','draft')),0),
                  coalesce(sum(coalesce((to_jsonb(i)->>'outstanding_amount')::numeric,(to_jsonb(i)->>'outstanding')::numeric,(to_jsonb(i)->>'balance')::numeric,0))
                    filter (where lower(coalesce(to_jsonb(i)->>'status','')) not in ('cancelled','draft')),0),
                  coalesce(sum(coalesce((to_jsonb(i)->>'outstanding_amount')::numeric,(to_jsonb(i)->>'outstanding')::numeric,(to_jsonb(i)->>'balance')::numeric,0))
                    filter (where lower(coalesce(to_jsonb(i)->>'status','')) not in ('cancelled','draft')
                              and (to_jsonb(i)->>'due_date')::date < %L),0)
                from %I i$q$, p_today, t_ar) into v_rev, v_ar, v_ar_over;
      res := res || jsonb_build_object('ar_source', t_ar, 'revenue', v_rev, 'receivable', v_ar, 'receivable_overdue', v_ar_over);
    exception when others then t_ar := null; res := res || jsonb_build_object('ar_error', sqlerrm);
    end;
  end if;
  -- Phải trả: hoá đơn mua còn nợ
  t_ap := ceo_first_table(array['fin_purchase_invoices','purchase_invoices','ap_invoices']);
  if t_ap is not null then
    begin
      execute format($q$select coalesce(sum(coalesce((to_jsonb(i)->>'outstanding_amount')::numeric,(to_jsonb(i)->>'outstanding')::numeric,(to_jsonb(i)->>'balance')::numeric,0))
                    filter (where lower(coalesce(to_jsonb(i)->>'status','')) not in ('cancelled','draft')),0),
                  coalesce(sum(coalesce((to_jsonb(i)->>'outstanding_amount')::numeric,(to_jsonb(i)->>'outstanding')::numeric,(to_jsonb(i)->>'balance')::numeric,0))
                    filter (where lower(coalesce(to_jsonb(i)->>'status','')) not in ('cancelled','draft')
                              and (to_jsonb(i)->>'due_date')::date < %L),0)
                from %I i$q$, p_today, t_ap) into v_ap, v_ap_over;
      res := res || jsonb_build_object('ap_source', t_ap, 'payable', v_ap, 'payable_overdue', v_ap_over);
    exception when others then t_ap := null; res := res || jsonb_build_object('ap_error', sqlerrm);
    end;
  end if;
  -- Lãi lỗ theo mã đơn: view/bảng của module Tài chính (cột: project_code|code, revenue, cost|total_cost, margin|profit)
  t_pl := ceo_first_table(array['fin_project_pnl_v','project_pnl_v','project_pnl','fin_project_pnl','project_profit_v']);
  if t_pl is not null then
    begin
      execute format($q$select coalesce(jsonb_agg(x order by (x->>'margin')::numeric nulls last), '[]'::jsonb) from (
          select jsonb_build_object(
            'project_code', coalesce(to_jsonb(p)->>'project_code', to_jsonb(p)->>'code'),
            'revenue', coalesce((to_jsonb(p)->>'revenue')::numeric, 0),
            'cost', coalesce((to_jsonb(p)->>'total_cost')::numeric, (to_jsonb(p)->>'cost')::numeric, 0),
            'margin', coalesce((to_jsonb(p)->>'margin')::numeric, (to_jsonb(p)->>'profit')::numeric,
                               coalesce((to_jsonb(p)->>'revenue')::numeric,0) - coalesce((to_jsonb(p)->>'total_cost')::numeric,(to_jsonb(p)->>'cost')::numeric,0))) x
            from %I p limit 200) q$q$, t_pl) into v;
      res := res || jsonb_build_object('pnl_source', t_pl, 'pnl', v);
    exception when others then t_pl := null; res := res || jsonb_build_object('pnl_error', sqlerrm);
    end;
  end if;

  res := res || jsonb_build_object('available', (t_ar is not null or t_ap is not null or t_pl is not null));
  -- Số tạm khi chưa có hoá đơn: giá trị hợp đồng đang hiệu lực + giá trị đơn bán chưa huỷ
  res := res || jsonb_build_object(
    'contract_value_active', coalesce((select sum(value) from sales_contracts where status = 'active'), 0),
    'sales_orders_value', coalesce((select sum(total) from sales_orders where status <> 'cancelled'), 0));
  return res;
end $$;

-- ============ RPC chính ============
create or replace function ceo_dashboard() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  rs jsonb := jsonb_build_object('generated_at', now(), 'today', v_today);
  v jsonb; v2 jsonb; v3 jsonb; n1 numeric; n2 numeric; n3 numeric; n4 numeric;
begin
  if not has_perm('ceo_dashboard', 'view') then raise exception 'Bạn không có quyền xem Dashboard CEO'; end if;

  -- ---------- 1. ĐƠN HÀNG: phễu T0–T9, trễ hạn, sắp đến hạn, bị chặn ----------
  begin
    with act as (
      select p.id, p.code, p.name, p.status, p.due_date, p.situation, c.name as customer_name, o.full_name as owner_name,
             coalesce((select round(sum(progress * weight) / nullif(sum(weight), 0)) from project_steps s where s.project_id = p.id), 0) as pct,
             (select s.seq from project_steps s where s.project_id = p.id and s.progress < 100 order by s.seq limit 1) as stage
        from projects p left join partners c on c.id = p.customer_id left join profiles o on o.id = p.owner_id
       where p.status not in ('done','cancelled')
    ), items as (
      select a.*, case when a.due_date is not null then a.due_date - v_today end as days_left,
             (select count(*) from project_issues i where i.project_id = a.id and i.status in ('open','in_progress')) as open_issues
        from act a
    )
    select jsonb_build_object(
      'active', (select count(*) from items),
      'overdue', (select count(*) from items where due_date < v_today),
      'due_14d', (select count(*) from items where due_date between v_today and v_today + 14),
      'blocked', (select count(*) from items where status = 'blocked'),
      'done_30d', (select count(*) from projects where status = 'done' and coalesce((select max(actual_end) from project_steps s where s.project_id = projects.id), v_today) >= v_today - 30),
      'funnel', coalesce((select jsonb_agg(jsonb_build_object('seq', g.seq, 'label', case when g.seq = 10 then 'Đã xong mọi mốc' else coalesce(
              (select s.name from project_steps s where s.seq = g.seq and s.name like 'T%' limit 1), 'T' || g.seq) end,
              'count', (select count(*) from items i where coalesce(i.stage, 10) = g.seq)) order by g.seq)
              from generate_series(0, 10) g(seq)), '[]'),
      'items', coalesce((select jsonb_agg(jsonb_build_object('code', code, 'name', name, 'customer', customer_name, 'status', status,
              'due_date', due_date, 'days_left', days_left, 'progress', pct, 'stage', coalesce(stage, 10), 'owner', owner_name,
              'open_issues', open_issues) order by due_date nulls last, code) from items), '[]'),
      'blocked_list', coalesce((select jsonb_agg(jsonb_build_object('code', code, 'name', name, 'customer', customer_name, 'due_date', due_date,
              'reason', nullif(trim(concat_ws(' · ', situation, (select string_agg(i.title, '; ' order by i.created_at desc) from project_issues i
                                                where i.project_id = items.id and i.status in ('open','in_progress')))), ''))
              order by due_date nulls last) from items where status = 'blocked'), '[]')
    ) into v;
    rs := rs || jsonb_build_object('orders', v);
  exception when others then rs := rs || jsonb_build_object('orders', jsonb_build_object('error', sqlerrm));
  end;

  -- ---------- 2. SẢN XUẤT: LSX đang chạy, công đoạn, giờ chuẩn vs thực tế, tải theo trạm ----------
  begin
    select jsonb_build_object(
      'wo_running', (select count(*) from work_orders where status in ('released','in_process')),
      'wo_completed_30d', (select count(*) from work_orders where status = 'completed' and updated_at >= now() - interval '30 days'),
      'ops_open', (select count(*) from job_cards where status not in ('Completed','Cancelled')),
      'ops_running', (select count(*) from job_cards where status = 'Work In Progress'),
      'planned_hours', coalesce((select sum(planned_hours) from job_cards where status <> 'Cancelled'), 0),
      'actual_hours', coalesce((select sum(actual_hours) from job_cards where status <> 'Cancelled'), 0),
      'done_planned_hours', coalesce((select sum(planned_hours) from job_cards where status = 'Completed'), 0),
      'done_actual_hours', coalesce((select sum(actual_hours) from job_cards where status = 'Completed'), 0),
      'work_orders', coalesce((select jsonb_agg(jsonb_build_object('code', w.code, 'project_code', w.project_code, 'product', w.product_name,
          'status', w.status, 'qty', w.qty, 'produced_qty', w.produced_qty, 'ops_done', w.ops_done, 'ops_total', w.ops_total,
          'current_op', w.current_op, 'planned_hours', w.planned_hours, 'actual_hours', w.actual_hours, 'due_date', w.due_date)
          order by w.due_date nulls last, w.code) from work_orders_v w where w.status in ('released','in_process')), '[]'),
      'stations', coalesce((select jsonb_agg(jsonb_build_object('code', s.code, 'name', s.name, 'capacity', s.capacity,
          'open_ops', coalesce(l.open_ops, 0), 'running_ops', coalesce(l.running_ops, 0), 'remaining_hours', coalesce(l.remaining, 0),
          'load_pct', round(100.0 * coalesce(l.running_ops, 0) / greatest(s.capacity, 1))) order by coalesce(l.remaining, 0) desc, s.name)
          from workstations s left join (
            select workstation_id, count(*) filter (where status not in ('Completed','Cancelled')) as open_ops,
                   count(*) filter (where status = 'Work In Progress') as running_ops,
                   sum(greatest(planned_hours - actual_hours, 0)) filter (where status not in ('Completed','Cancelled')) as remaining
              from job_cards group by workstation_id) l on l.workstation_id = s.id
          where s.active), '[]')
    ) into v;
    rs := rs || jsonb_build_object('production', v);
  exception when others then rs := rs || jsonb_build_object('production', jsonb_build_object('error', sqlerrm));
  end;

  -- ---------- 3. KHO: giá trị tồn vật tư, thành phẩm sẵn giao ----------
  begin
    select coalesce(sum(c.value), 0) into n1 from stock_ledger_costs c;
    select count(*) into n2 from (
      select m.id from materials m left join stock_ledger sl on sl.material_id = m.id
       where m.min_stock > 0 group by m.id, m.min_stock having coalesce(sum(sl.qty), 0) < m.min_stock) q;
    select coalesce(sum(on_hand), 0), coalesce(sum(stock_value), 0) into n3, n4 from product_stock where on_hand > 0;
    select jsonb_build_object(
      'material_value', n1, 'materials_below_min', n2, 'fg_qty', n3, 'fg_value', n4,
      'by_warehouse', coalesce((select jsonb_agg(jsonb_build_object('warehouse', w.name, 'value', x.val) order by x.val desc)
          from (select sl.warehouse_id, sum(c.value) val from stock_ledger sl join stock_ledger_costs c on c.ledger_id = sl.id group by sl.warehouse_id) x
          join warehouses w on w.id = x.warehouse_id), '[]'),
      'top_materials', coalesce((select jsonb_agg(jsonb_build_object('code', code, 'name', name, 'value', val) order by val desc) from (
          select m.code, m.name, sum(c.value) val from stock_ledger sl join stock_ledger_costs c on c.ledger_id = sl.id
            join materials m on m.id = sl.material_id group by m.code, m.name having sum(c.value) > 0 order by sum(c.value) desc limit 10) t), '[]'),
      'fg_by_project', coalesce((select jsonb_agg(jsonb_build_object('project_code', pj.code, 'project_name', pj.name, 'qty', x.q, 'value', x.val)
          order by x.val desc) from (select project_id, sum(qty) q, sum(value) val from product_ledger where project_id is not null
            group by project_id having sum(qty) > 0) x join projects pj on pj.id = x.project_id), '[]'),
      'fg_items', coalesce((select jsonb_agg(jsonb_build_object('code', code, 'name', name, 'warehouse', warehouse_name, 'qty', on_hand, 'value', stock_value)
          order by stock_value desc) from product_stock where on_hand > 0), '[]')
    ) into v;
    rs := rs || jsonb_build_object('inventory', v);
  exception when others then rs := rs || jsonb_build_object('inventory', jsonb_build_object('error', sqlerrm));
  end;

  -- ---------- 4. MUA HÀNG: PO chờ duyệt, PO trễ ----------
  begin
    select jsonb_build_object(
      'po_pending', (select count(*) from purchase_orders where status = 'pending'),
      'po_pending_value', coalesce((select sum(total) from purchase_orders where status = 'pending'), 0),
      'po_late', (select count(*) from purchase_orders where status in ('approved','sent','partial') and expected_date < v_today),
      'po_open', (select count(*) from purchase_orders where status in ('approved','sent','partial')),
      'po_open_value', coalesce((select sum(total) from purchase_orders where status in ('approved','sent','partial')), 0),
      'pr_pending', (select count(*) from purchase_requests where status = 'pending'),
      'po_pending_list', coalesce((select jsonb_agg(jsonb_build_object('code', o.code, 'supplier', s.name, 'total', o.total,
          'submitted_at', o.submitted_at, 'expected_date', o.expected_date, 'projects', (
            select string_agg(distinct pj.code, ', ') from po_lines l join pr_line_allocations a on a.pr_line_id = l.pr_line_id
              join projects pj on pj.id = a.project_id where l.po_id = o.id)) order by o.submitted_at nulls last)
          from purchase_orders o join partners s on s.id = o.supplier_id where o.status = 'pending'), '[]'),
      'po_late_list', coalesce((select jsonb_agg(jsonb_build_object('code', o.code, 'supplier', s.name, 'total', o.total,
          'status', o.status, 'expected_date', o.expected_date, 'days_late', v_today - o.expected_date, 'projects', (
            select string_agg(distinct pj.code, ', ') from po_lines l join pr_line_allocations a on a.pr_line_id = l.pr_line_id
              join projects pj on pj.id = a.project_id where l.po_id = o.id)) order by o.expected_date)
          from purchase_orders o join partners s on s.id = o.supplier_id
         where o.status in ('approved','sent','partial') and o.expected_date < v_today), '[]')
    ) into v;
    rs := rs || jsonb_build_object('purchasing', v);
  exception when others then rs := rs || jsonb_build_object('purchasing', jsonb_build_object('error', sqlerrm));
  end;

  -- ---------- 5. CHẤT LƯỢNG và 6. TÀI CHÍNH (dò bảng của module khác) ----------
  begin rs := rs || jsonb_build_object('quality', ceo_quality(v_today));
  exception when others then rs := rs || jsonb_build_object('quality', jsonb_build_object('error', sqlerrm)); end;
  begin rs := rs || jsonb_build_object('finance', ceo_finance(v_today));
  exception when others then rs := rs || jsonb_build_object('finance', jsonb_build_object('error', sqlerrm)); end;

  -- ---------- 7. CỔNG B2B: yêu cầu của khách đang chờ ALDA ----------
  begin
    select jsonb_build_object(
      'requests_open', (select count(*) from portal_requests where status = 'open'),   -- đang chờ ALDA trả lời
      'drawings_pending', (select count(*) from shared_documents where kind = 'drawing' and shared and approval_status = 'pending'),
      'customer_accounts', (select count(*) from portal_accounts where active)) into v;
    rs := rs || jsonb_build_object('portal', v);
  exception when others then rs := rs || jsonb_build_object('portal', jsonb_build_object('error', sqlerrm));
  end;
  return rs;
end $$;

-- ============ RPC chỉ-đọc cho bot / trợ lý AI (chị Hương, GoBot…): cùng quyền ceo_dashboard, không kèm danh sách chi tiết ============
create or replace function ai_company_snapshot() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare d jsonb;
begin
  d := ceo_dashboard();
  return jsonb_build_object(
    'today', d->'today',
    'orders', (d->'orders') - 'items' - 'blocked_list',
    'blocked', d->'orders'->'blocked_list',
    'production', (d->'production') - 'work_orders' - 'stations',
    'inventory', (d->'inventory') - 'by_warehouse' - 'top_materials' - 'fg_items' - 'fg_by_project',
    'purchasing', (d->'purchasing') - 'po_pending_list' - 'po_late_list',
    'quality', (d->'quality') - 'ncr_list',
    'finance', d->'finance');
end $$;

revoke all on function ceo_first_table(text[]), ceo_quality(date), ceo_finance(date) from public, anon, authenticated;
revoke all on function ceo_dashboard(), ai_company_snapshot() from public, anon;
grant execute on function ceo_dashboard(), ai_company_snapshot() to authenticated;
