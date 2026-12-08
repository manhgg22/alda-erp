-- 0061 — BÁN HÀNG & CRM + DỰ ÁN T0–T9 — phần HÀM / RPC (mọi ghi dữ liệu đi qua đây, security definer, kiểm quyền + trạng thái)
--
-- RPC cho web:
--   CRM        sales_lead_save · sales_lead_action · sales_lead_to_customer
--   Báo giá    sales_quote_save · sales_quote_check · sales_quote_action (submit/approve/reject/recall/send/won/lost/revise/cancel)
--   Hợp đồng   sales_contract_from_quote · sales_contract_save · sales_contract_action (submit/approve/reject/recall/cancel/close) · decide_contract
--   Phụ lục    sales_amendment_save · sales_amendment_action (submit/approve/reject/recall/cancel)
--   Đợt TT     sales_payment_term_trigger
--   Giao hàng  sales_deliverable · sales_delivery_save · sales_delivery_action (start/confirm/cancel/retry_erp) · sales_my_deliveries
--   Dự án      project_timeline · project_milestones_board · project_milestone_set
--   Quy tắc    sales_rule_save (admin)
-- Mốc tự động: T5 (BOM duyệt) · T6 (PO gắn dự án) · T7 (vật tư dự án nhập kho) · T9 (giao hàng — ở 0062). T8 do bridge_apply_wo.

-- ============ Tiện ích ============
create or replace function sales_today() returns date language sql stable as $$ select (now() at time zone 'Asia/Ho_Chi_Minh')::date $$;

create or replace function sales_guard(p_module text, p_action text) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not has_perm(p_module, p_action) then
    raise exception 'Không có quyền % (%)', case p_module when 'sales' then 'Bán hàng' when 'sales.delivery' then 'Giao hàng' when 'sales.prices' then 'xem giá bán' else p_module end, p_action;
  end if;
end $$;

create or replace function sales_log(p_lead uuid, p_kind text, p_body text) returns void
language sql security definer set search_path = public as $$
  insert into sales_lead_activities(lead_id, kind, body, by_user) select p_lead, p_kind, p_body, auth.uid() where p_lead is not null;
$$;

-- Người duyệt được thông báo: admin + người có sales:approve và đúng vai trò của quy tắc
create or replace function sales_notify_approvers(p_hits jsonb, p_title text, p_body text, p_link text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform notify(p.id, p_title, p_body, p_link) from profiles p
   where p.active and (p.role_id = 'admin' or (p.role_id in (select h->>'approver_role' from jsonb_array_elements(p_hits) h)
     and exists (select 1 from role_permissions r where r.role_id = p.role_id and r.module = 'sales' and r.action = 'approve' and r.allowed)));
end $$;

create or replace function sales_can_approve(p_hits jsonb) returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and (is_admin() or (has_perm('sales','approve')
    and not exists (select 1 from jsonb_array_elements(coalesce(p_hits,'[]')) h where h->>'approver_role' <> my_role())));
$$;

-- Đánh giá quy tắc duyệt.  p_lines: [{description, unit_price, discount_pct, ref_price, cost_price}]
create or replace function sales_eval_rules(p_doc_type text, p_lines jsonb, p_total numeric, p_deposit numeric) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r sales_approval_rules; hits jsonb := '[]'; det text;
begin
  for r in select * from sales_approval_rules where doc_type = p_doc_type and active order by sort loop
    det := null;
    if r.kind = 'always' then det := 'Bắt buộc duyệt';
    elsif r.kind = 'value_above' and coalesce(p_total, 0) > r.threshold then
      det := 'Giá trị ' || to_char(p_total, 'FM999G999G999G999') || ' đ > ' || to_char(r.threshold, 'FM999G999G999G999') || ' đ';
    elsif r.kind = 'deposit_below' and coalesce(p_deposit, 0) < r.threshold then
      det := 'Tạm ứng ' || coalesce(round(p_deposit, 1), 0) || '% < ' || r.threshold || '%';
    elsif r.kind = 'below_ref_price' then
      select string_agg(format('%s: %s đ < tham chiếu %s đ', x->>'description',
               to_char(round((x->>'unit_price')::numeric * (1 - coalesce((x->>'discount_pct')::numeric, 0) / 100)), 'FM999G999G999G999'),
               to_char((x->>'ref_price')::numeric, 'FM999G999G999G999')), '; ')
        into det from jsonb_array_elements(p_lines) x
       where coalesce((x->>'ref_price')::numeric, 0) > 0
         and (x->>'unit_price')::numeric * (1 - coalesce((x->>'discount_pct')::numeric, 0) / 100) < (x->>'ref_price')::numeric * (1 - r.threshold / 100);
    elsif r.kind = 'margin_below' then
      select string_agg(format('%s: biên LN %s%%', x->>'description',
               round(100 * (1 - (x->>'cost_price')::numeric / nullif((x->>'unit_price')::numeric * (1 - coalesce((x->>'discount_pct')::numeric, 0) / 100), 0)), 1)), '; ')
        into det from jsonb_array_elements(p_lines) x
       where coalesce((x->>'cost_price')::numeric, 0) > 0
         and (x->>'unit_price')::numeric * (1 - coalesce((x->>'discount_pct')::numeric, 0) / 100) * (1 - r.threshold / 100) < (x->>'cost_price')::numeric;
    elsif r.kind = 'discount_above' then
      select string_agg(format('%s: CK %s%%', x->>'description', (x->>'discount_pct')::numeric), '; ') into det
        from jsonb_array_elements(p_lines) x where coalesce((x->>'discount_pct')::numeric, 0) > r.threshold;
    end if;
    if det is not null then
      hits := hits || jsonb_build_object('rule_id', r.id, 'kind', r.kind, 'name', r.name, 'detail', det, 'approver_role', r.approver_role);
    end if;
  end loop;
  return hits;
end $$;

-- Tạm ứng (%) của kế hoạch thanh toán = tổng % các đợt "ký HĐ"
create or replace function sales_plan_deposit(p_plan jsonb) returns numeric language sql immutable as $$
  select coalesce(sum((x->>'percent')::numeric), 0) from jsonb_array_elements(coalesce(p_plan,'[]')) x where x->>'trigger' = 'contract_signed';
$$;

-- ============ Mốc T0–T9 ============
-- Đặt tiến độ mốc Tn của dự án (chỉ tiến lên, trừ khi p_force). Dự án không dùng mẫu T0–T9 → bỏ qua.
create or replace function sales_ms_set(p_project uuid, p_seq int, p_progress numeric, p_source text, p_note text default null, p_force boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare today date := sales_today();
begin
  update project_steps s set
    progress = case when p_force then least(100, greatest(0, p_progress)) else greatest(s.progress, least(100, greatest(0, p_progress))) end,
    actual_start = case when p_progress > 0 then coalesce(s.actual_start, today) else s.actual_start end,
    actual_end = case when (p_force or s.progress < 100) and p_progress >= 100 then coalesce(case when s.progress >= 100 then s.actual_end end, today)
                      when p_force and p_progress < 100 then null else s.actual_end end,
    source = coalesce(p_source, s.source), note = coalesce(p_note, s.note),
    done_by = case when p_progress >= 100 then coalesce(auth.uid(), s.done_by) else s.done_by end,
    updated_at = now()
  where s.project_id = p_project and s.name ~ ('^T' || p_seq || '([^0-9]|$)');
end $$;
revoke all on function sales_ms_set(uuid,int,numeric,text,text,boolean) from public, anon, authenticated;

-- Áp mẫu T0–T9 cho dự án (dùng khi HĐ duyệt)
create or replace function sales_apply_t_template(p_project uuid) returns void
language plpgsql security definer set search_path = public as $$
declare tpl uuid := 'a1da0000-0000-4000-8000-000000000010';
begin
  delete from project_steps where project_id = p_project;
  insert into project_steps(project_id, seq, name, weight)
  select p_project, seq, name, weight from progress_template_steps where template_id = tpl order by seq;
  update projects set template_id = tpl where id = p_project;
end $$;
revoke all on function sales_apply_t_template(uuid) from public, anon, authenticated;

-- T5: BOM của sản phẩm được duyệt
create or replace function sales_ms_on_bom() returns trigger language plpgsql security definer set search_path = public as $$
declare p record;
begin
  if new.status = 'approved' and (tg_op = 'INSERT' or old.status is distinct from 'approved') and new.product_id is not null then
    for p in select id from projects where product_id = new.product_id and status not in ('done','cancelled') loop
      perform sales_ms_set(p.id, 5, 100, 'auto:bom', 'BOM ' || coalesce(new.version, '') || ' đã duyệt');
    end loop;
  end if;
  return null;
end $$;
drop trigger if exists sales_ms_bom on bom;
create trigger sales_ms_bom after insert or update of status on bom for each row execute function sales_ms_on_bom();

-- T6: PO (đã duyệt/gửi NCC) có dòng phân bổ cho dự án
create or replace function sales_ms_on_po() returns trigger language plpgsql security definer set search_path = public as $$
declare p record;
begin
  if new.status in ('approved','sent','partial','received') and old.status is distinct from new.status then
    for p in select distinct a.project_id from po_lines l join pr_line_allocations a on a.pr_line_id = l.pr_line_id where l.po_id = new.id loop
      perform sales_ms_set(p.project_id, 6, 100, 'auto:po', 'PO ' || coalesce(new.code, ''));
    end loop;
  end if;
  return null;
end $$;
drop trigger if exists sales_ms_po on purchase_orders;
create trigger sales_ms_po after update of status on purchase_orders for each row execute function sales_ms_on_po();

-- T7: vật tư của dự án nhập kho (sổ kho = bản sao ERPNext) → % vật tư BOM đã về
create or replace function sales_ms_t7_progress(p_project uuid) returns numeric
language sql stable security definer set search_path = public as $$
  with need as (select material_id, required_qty from project_material_needs where project_id = p_project and required_qty > 0),
  got as (select material_id, sum(qty) q from stock_ledger where project_id = p_project and qty > 0 and source = 'receipt' group by material_id)
  select case when not exists (select 1 from need) then 100
              else round(100 * sum(least(coalesce(g.q, 0), n.required_qty)) / nullif(sum(n.required_qty), 0)) end
  from need n left join got g on g.material_id = n.material_id;
$$;
create or replace function sales_ms_on_receipt() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.project_id is not null and new.qty > 0 and new.source = 'receipt' then
    perform sales_ms_set(new.project_id, 7, coalesce(sales_ms_t7_progress(new.project_id), 0), 'auto:receipt', 'Nhập kho ' || coalesce(new.erp_voucher_no, ''));
  end if;
  return null;
end $$;
drop trigger if exists sales_ms_receipt on stock_ledger;
create trigger sales_ms_receipt after insert on stock_ledger for each row execute function sales_ms_on_receipt();

-- ============ Đợt thanh toán: mốc xảy ra → tới hạn ============
create or replace function sales_terms_trigger(p_contract uuid, p_event text) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update contract_payment_terms set status = 'due', triggered_at = now(), due_date = coalesce(due_date, sales_today() + due_days), updated_at = now()
   where contract_id = p_contract and trigger_event = p_event and status = 'pending';
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function sales_terms_trigger(uuid,text) from public, anon, authenticated;

-- ============ Khoá hợp đồng đã duyệt (chỉ đổi qua phụ lục) ============
create or replace function sales_contract_lock() returns trigger language plpgsql security definer set search_path = public as $$
declare st text; cid uuid; amend boolean := coalesce(current_setting('alda.sales_amend', true), '') = '1';
begin
  if amend then return case when tg_op = 'DELETE' then old else new end; end if;
  if tg_table_name = 'sales_contracts' then
    if old.status in ('active','closed','expired') then
      if tg_op = 'DELETE' then raise exception 'Hợp đồng % đã duyệt — không xoá được', old.code; end if;
      if (new.value, new.subtotal, new.vat_total, new.customer_id, new.title, new.kind, new.delivery_date, new.delivery_terms,
          new.payment_terms_text, new.warranty, new.quote_id, new.valid_from, new.valid_to)
         is distinct from
         (old.value, old.subtotal, old.vat_total, old.customer_id, old.title, old.kind, old.delivery_date, old.delivery_terms,
          old.payment_terms_text, old.warranty, old.quote_id, old.valid_from, old.valid_to) then
        raise exception 'Hợp đồng % đã duyệt — chỉ thay đổi qua phụ lục', old.code;
      end if;
    end if;
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  cid := case when tg_op = 'DELETE' then old.contract_id else new.contract_id end;
  select status into st from sales_contracts where id = cid;
  if st in ('active','closed','expired') then
    if tg_table_name = 'sales_contract_lines' then
      if tg_op = 'UPDATE' and (to_jsonb(new) - 'project_id') = (to_jsonb(old) - 'project_id') then return new; end if;
    elsif tg_table_name = 'contract_payment_terms' then
      -- Tài chính / hệ thống chỉ được đổi trạng thái thu, số đã xuất HĐ/đã thu, ngày tới hạn
      if tg_op = 'UPDATE' and (new.seq, new.name, new.percent, new.amount, new.trigger_event, new.due_days, new.contract_id)
                              is not distinct from (old.seq, old.name, old.percent, old.amount, old.trigger_event, old.due_days, old.contract_id) then
        return new;
      end if;
    end if;
    raise exception 'Hợp đồng đã duyệt — chỉ thay đổi qua phụ lục';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
drop trigger if exists sales_contract_lock on sales_contracts;
create trigger sales_contract_lock before update or delete on sales_contracts for each row execute function sales_contract_lock();
drop trigger if exists sales_contract_lock on sales_contract_lines;
create trigger sales_contract_lock before insert or update or delete on sales_contract_lines for each row execute function sales_contract_lock();
drop trigger if exists sales_contract_lock on contract_payment_terms;
create trigger sales_contract_lock before insert or update or delete on contract_payment_terms for each row execute function sales_contract_lock();

-- ============ CRM — Yêu cầu khách ============
create or replace function sales_lead_save(p_id uuid, p_row jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare l sales_leads; id_ uuid := p_id; old_owner uuid; new_owner uuid;
begin
  if p_id is null then
    perform sales_guard('sales','create');
    insert into sales_leads(source, source_ref, customer_id, customer_name, contact_name, phone, email, address, title, product_id, qty, specs,
                            requirement, expected_date, estimated_value, owner_id, respond_by)
    values (coalesce(nullif(p_row->>'source',''), 'phone'), nullif(p_row->>'source_ref',''), nullif(p_row->>'customer_id','')::uuid,
            nullif(btrim(p_row->>'customer_name'),''), nullif(p_row->>'contact_name',''), nullif(p_row->>'phone',''), nullif(p_row->>'email',''),
            nullif(p_row->>'address',''), coalesce(nullif(btrim(p_row->>'title'),''), 'Yêu cầu mới'), nullif(p_row->>'product_id','')::uuid,
            coalesce(nullif(p_row->>'qty','')::numeric, 1), coalesce(p_row->'specs', '{}'::jsonb), nullif(p_row->>'requirement',''),
            nullif(p_row->>'expected_date','')::date, case when sales_can_price() then nullif(p_row->>'estimated_value','')::numeric end,
            coalesce(nullif(p_row->>'owner_id','')::uuid, auth.uid()), coalesce(nullif(p_row->>'respond_by','')::date, sales_today() + 1))
    returning * into l;
    id_ := l.id;
    perform sales_log(id_, 'system', 'Tiếp nhận yêu cầu qua ' || case l.source when 'zalo' then 'Zalo' when 'phone' then 'điện thoại' when 'email' then 'email'
      when 'contractor' then 'nhà thầu' when 'walk_in' then 'gặp trực tiếp' when 'website' then 'website' else 'kênh khác' end);
    new_owner := l.owner_id;
  else
    perform sales_guard('sales','update');
    select * into l from sales_leads where id = p_id for update;
    if not found then raise exception 'Không thấy yêu cầu khách'; end if;
    if l.status in ('won','cancelled') then raise exception 'Yêu cầu % đã đóng — không sửa được', l.code; end if;
    old_owner := l.owner_id;
    update sales_leads set
      source = coalesce(nullif(p_row->>'source',''), source),
      source_ref = case when p_row ? 'source_ref' then nullif(p_row->>'source_ref','') else source_ref end,
      customer_id = case when p_row ? 'customer_id' then nullif(p_row->>'customer_id','')::uuid else customer_id end,
      customer_name = case when p_row ? 'customer_name' then nullif(btrim(p_row->>'customer_name'),'') else customer_name end,
      contact_name = case when p_row ? 'contact_name' then nullif(p_row->>'contact_name','') else contact_name end,
      phone = case when p_row ? 'phone' then nullif(p_row->>'phone','') else phone end,
      email = case when p_row ? 'email' then nullif(p_row->>'email','') else email end,
      address = case when p_row ? 'address' then nullif(p_row->>'address','') else address end,
      title = coalesce(nullif(btrim(p_row->>'title'),''), title),
      product_id = case when p_row ? 'product_id' then nullif(p_row->>'product_id','')::uuid else product_id end,
      qty = coalesce(nullif(p_row->>'qty','')::numeric, qty),
      specs = coalesce(p_row->'specs', specs),
      requirement = case when p_row ? 'requirement' then nullif(p_row->>'requirement','') else requirement end,
      expected_date = case when p_row ? 'expected_date' then nullif(p_row->>'expected_date','')::date else expected_date end,
      estimated_value = case when p_row ? 'estimated_value' and sales_can_price() then nullif(p_row->>'estimated_value','')::numeric else estimated_value end,
      owner_id = coalesce(nullif(p_row->>'owner_id','')::uuid, owner_id),
      respond_by = case when p_row ? 'respond_by' then nullif(p_row->>'respond_by','')::date else respond_by end,
      updated_at = now()
    where id = p_id returning owner_id into new_owner;
  end if;
  if new_owner is distinct from old_owner and new_owner is distinct from auth.uid() then
    perform notify(new_owner, 'Yêu cầu khách mới giao cho bạn', (select code || ' · ' || title from sales_leads where id = id_), '/sales?lead=' || id_);
    if old_owner is not null then perform sales_log(id_, 'system', 'Đổi người phụ trách: ' || coalesce((select full_name from profiles where id = new_owner), '?')); end if;
  end if;
  return id_;
end $$;

create or replace function sales_lead_action(p_id uuid, p_action text, p_data jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare l sales_leads; reason text := nullif(btrim(p_data->>'reason'), ''); body text := nullif(btrim(p_data->>'body'), '');
begin
  perform sales_guard('sales','update');
  select * into l from sales_leads where id = p_id for update;
  if not found then raise exception 'Không thấy yêu cầu khách'; end if;
  if p_action = 'note' then
    if body is null then raise exception 'Nhập nội dung trao đổi'; end if;
    insert into sales_lead_activities(lead_id, kind, body, at) values (p_id,
      case when p_data->>'kind' in ('note','call','zalo','email','meeting') then p_data->>'kind' else 'note' end, body,
      coalesce(nullif(p_data->>'at','')::timestamptz, now()));
    update sales_leads set updated_at = now() where id = p_id;
  elsif p_action = 'assign' then
    perform sales_lead_save(p_id, jsonb_build_object('owner_id', p_data->>'owner_id'));
  elsif p_action = 'quoting' then
    if l.status <> 'new' then raise exception 'Chỉ chuyển "Đang báo giá" từ yêu cầu mới'; end if;
    update sales_leads set status = 'quoting', updated_at = now() where id = p_id;
    perform sales_log(p_id, 'status', 'Chuyển sang: Đang báo giá');
  elsif p_action = 'lost' then
    if l.status not in ('new','quoting') then raise exception 'Yêu cầu không còn mở'; end if;
    if reason is null then raise exception 'Cần ghi lý do thua (giá, hạn giao, khách huỷ…)'; end if;
    update sales_leads set status = 'lost', lost_reason = reason, closed_at = now(), updated_at = now() where id = p_id;
    update sales_quotes set status = 'lost', lost_reason = reason, updated_at = now() where lead_id = p_id and status in ('draft','pending','approved','sent','rejected');
    perform sales_log(p_id, 'status', 'Thua: ' || reason);
  elsif p_action = 'cancel' then
    if l.status not in ('new','quoting') then raise exception 'Yêu cầu không còn mở'; end if;
    update sales_leads set status = 'cancelled', lost_reason = reason, closed_at = now(), updated_at = now() where id = p_id;
    perform sales_log(p_id, 'status', 'Huỷ yêu cầu' || coalesce(': ' || reason, ''));
  elsif p_action = 'reopen' then
    if l.status not in ('lost','cancelled') then raise exception 'Chỉ mở lại yêu cầu đã thua / huỷ'; end if;
    update sales_leads set status = case when exists (select 1 from sales_quotes where lead_id = p_id) then 'quoting' else 'new' end,
      lost_reason = null, closed_at = null, updated_at = now() where id = p_id;
    perform sales_log(p_id, 'status', 'Mở lại yêu cầu');
  else raise exception 'Thao tác không hợp lệ: %', p_action;
  end if;
  return (select to_jsonb(v) from sales_leads_v v where v.id = p_id);
end $$;

-- Khách mới (chưa có trong danh mục) → tạo khách hàng; trùng tên thì dùng khách có sẵn
create or replace function sales_lead_to_customer(p_lead uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare l sales_leads; cid uuid;
begin
  perform sales_guard('sales','create');
  select * into l from sales_leads where id = p_lead for update;
  if not found then raise exception 'Không thấy yêu cầu khách'; end if;
  if l.customer_id is not null then return l.customer_id; end if;
  select id into cid from partners where lower(btrim(name)) = lower(btrim(l.customer_name)) and kind in ('customer','both') limit 1;
  if cid is null then
    insert into partners(code, name, kind, contact_name, phone, email, address, owner_id)
    values (next_doc_no('KH'), l.customer_name, 'customer', l.contact_name, l.phone, l.email, l.address, coalesce(l.owner_id, auth.uid()))
    returning id into cid;
    perform sales_log(p_lead, 'system', 'Tạo khách hàng mới trong danh mục: ' || l.customer_name);
  else
    perform sales_log(p_lead, 'system', 'Gắn với khách hàng có sẵn: ' || l.customer_name);
  end if;
  update sales_leads set customer_id = cid, updated_at = now() where id = p_lead;
  update sales_quotes set customer_id = cid, updated_at = now() where lead_id = p_lead and customer_id is null;
  return cid;
end $$;

-- ============ Báo giá ============
create or replace function sales_quote_recalc(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update sales_quote_lines set amount = round(qty * unit_price * (1 - discount_pct / 100)),
    vat_amount = round(round(qty * unit_price * (1 - discount_pct / 100)) * vat_rate / 100),
    total = round(qty * unit_price * (1 - discount_pct / 100)) + round(round(qty * unit_price * (1 - discount_pct / 100)) * vat_rate / 100)
   where quote_id = p_id;
  update sales_quotes q set
    subtotal = coalesce((select sum(amount) from sales_quote_lines where quote_id = p_id), 0),
    discount_total = coalesce((select sum(round(qty * unit_price) - amount) from sales_quote_lines where quote_id = p_id), 0),
    vat_total = coalesce((select sum(vat_amount) from sales_quote_lines where quote_id = p_id), 0),
    total = coalesce((select sum(total) from sales_quote_lines where quote_id = p_id), 0),
    updated_at = now()
  where id = p_id;
end $$;
revoke all on function sales_quote_recalc(uuid) from public, anon, authenticated;

create or replace function sales_quote_lines_json(p_id uuid) returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('description', description, 'unit_price', unit_price, 'discount_pct', discount_pct,
    'ref_price', ref_price, 'cost_price', cost_price) order by seq), '[]') from sales_quote_lines where quote_id = p_id;
$$;
revoke all on function sales_quote_lines_json(uuid) from public, anon, authenticated;

create or replace function sales_quote_save(p_id uuid, p_head jsonb, p_lines jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare q sales_quotes; id_ uuid; x jsonb; n int := 0; ld sales_leads; plan jsonb; psum numeric;
begin
  perform sales_guard('sales', case when p_id is null then 'create' else 'update' end);
  perform sales_guard('sales.prices','view');
  plan := p_head->'payment_plan';
  if plan is not null and jsonb_typeof(plan) = 'array' and jsonb_array_length(plan) > 0 then
    select sum((e->>'percent')::numeric) into psum from jsonb_array_elements(plan) e;
    if abs(coalesce(psum, 0) - 100) > 0.001 then raise exception 'Các đợt thanh toán phải cộng đủ 100%% (đang %%%)', psum; end if;
  end if;
  if p_id is null then
    if nullif(p_head->>'lead_id','') is not null then select * into ld from sales_leads where id = (p_head->>'lead_id')::uuid; end if;
    insert into sales_quotes(lead_id, customer_id, project_id, title, contact_name, quote_date, valid_until, delivery_days, delivery_terms,
      payment_terms, payment_plan, warranty, note, owner_id)
    values (ld.id, coalesce(nullif(p_head->>'customer_id','')::uuid, ld.customer_id), nullif(p_head->>'project_id','')::uuid,
      coalesce(nullif(btrim(p_head->>'title'),''), ld.title, 'Báo giá'), coalesce(nullif(p_head->>'contact_name',''), ld.contact_name),
      coalesce(nullif(p_head->>'quote_date','')::date, sales_today()), coalesce(nullif(p_head->>'valid_until','')::date, sales_today() + 15),
      nullif(p_head->>'delivery_days','')::int, nullif(p_head->>'delivery_terms',''), nullif(p_head->>'payment_terms',''),
      coalesce(plan, '[{"name":"Tạm ứng khi ký hợp đồng","percent":25,"trigger":"contract_signed","due_days":0},{"name":"Thanh toán trước khi giao hàng","percent":75,"trigger":"before_delivery","due_days":0}]'::jsonb),
      nullif(p_head->>'warranty',''), nullif(p_head->>'note',''), coalesce(nullif(p_head->>'owner_id','')::uuid, ld.owner_id, auth.uid()))
    returning * into q;
    update sales_quotes set root_id = id where id = q.id;
    if ld.id is not null then
      if ld.status = 'new' then update sales_leads set status = 'quoting', updated_at = now() where id = ld.id; end if;
      perform sales_log(ld.id, 'system', 'Lập báo giá ' || q.code);
    end if;
  else
    select * into q from sales_quotes where id = p_id for update;
    if not found then raise exception 'Không thấy báo giá'; end if;
    if q.status not in ('draft','rejected') then raise exception 'Báo giá % đang ở trạng thái "%" — muốn sửa hãy tạo phiên bản mới', q.code, q.status; end if;
    update sales_quotes set
      customer_id = case when p_head ? 'customer_id' then nullif(p_head->>'customer_id','')::uuid else customer_id end,
      project_id = case when p_head ? 'project_id' then nullif(p_head->>'project_id','')::uuid else project_id end,
      title = coalesce(nullif(btrim(p_head->>'title'),''), title),
      contact_name = case when p_head ? 'contact_name' then nullif(p_head->>'contact_name','') else contact_name end,
      quote_date = coalesce(nullif(p_head->>'quote_date','')::date, quote_date),
      valid_until = case when p_head ? 'valid_until' then nullif(p_head->>'valid_until','')::date else valid_until end,
      delivery_days = case when p_head ? 'delivery_days' then nullif(p_head->>'delivery_days','')::int else delivery_days end,
      delivery_terms = case when p_head ? 'delivery_terms' then nullif(p_head->>'delivery_terms','') else delivery_terms end,
      payment_terms = case when p_head ? 'payment_terms' then nullif(p_head->>'payment_terms','') else payment_terms end,
      payment_plan = coalesce(plan, payment_plan),
      warranty = case when p_head ? 'warranty' then nullif(p_head->>'warranty','') else warranty end,
      note = case when p_head ? 'note' then nullif(p_head->>'note','') else note end,
      owner_id = coalesce(nullif(p_head->>'owner_id','')::uuid, owner_id),
      status = 'draft', updated_at = now()
    where id = p_id returning * into q;
  end if;
  id_ := q.id;
  if p_lines is not null then
    delete from sales_quote_lines where quote_id = id_;
    for x in select value from jsonb_array_elements(p_lines) loop
      n := n + 1;
      if coalesce(nullif(x->>'qty','')::numeric, 0) <= 0 then raise exception 'Dòng %: số lượng phải > 0', n; end if;
      insert into sales_quote_lines(id, quote_id, seq, product_id, description, specs, unit, qty, unit_price, discount_pct, vat_rate, ref_price, cost_price)
      values (coalesce(nullif(x->>'id','')::uuid, gen_random_uuid()), id_, n, nullif(x->>'product_id','')::uuid,
        coalesce(nullif(btrim(x->>'description'),''), (select name from products where id = nullif(x->>'product_id','')::uuid), 'Hàng hoá'),
        nullif(x->>'specs',''), coalesce(nullif(x->>'unit',''), 'bộ'), (x->>'qty')::numeric, coalesce(nullif(x->>'unit_price','')::numeric, 0),
        coalesce(nullif(x->>'discount_pct','')::numeric, 0), coalesce(nullif(x->>'vat_rate','')::numeric, 10),
        (select ref_price from products where id = nullif(x->>'product_id','')::uuid),            -- giá tham chiếu lấy từ danh mục, không tin client
        nullif(x->>'cost_price','')::numeric);
    end loop;
  end if;
  perform sales_quote_recalc(id_);
  return id_;
end $$;

create or replace function sales_quote_check(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare q sales_quotes;
begin
  perform sales_guard('sales','view');
  select * into q from sales_quotes where id = p_id;
  if not found then raise exception 'Không thấy báo giá'; end if;
  return sales_eval_rules('quote', sales_quote_lines_json(p_id), q.total, sales_plan_deposit(q.payment_plan));
end $$;

create or replace function sales_quote_action(p_id uuid, p_action text, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare q sales_quotes; hits jsonb; nid uuid; base text;
begin
  select * into q from sales_quotes where id = p_id for update;
  if not found then raise exception 'Không thấy báo giá'; end if;
  if p_action = 'submit' then
    perform sales_guard('sales','update');
    if q.status not in ('draft','rejected') then raise exception 'Chỉ gửi duyệt được báo giá nháp'; end if;
    if not exists (select 1 from sales_quote_lines where quote_id = p_id) or q.total <= 0 then raise exception 'Báo giá chưa có dòng hàng / giá trị'; end if;
    hits := sales_eval_rules('quote', sales_quote_lines_json(p_id), q.total, sales_plan_deposit(q.payment_plan));
    if jsonb_array_length(hits) = 0 then
      update sales_quotes set status = 'approved', needs_approval = false, approval_hits = '[]', submitted_by = auth.uid(), submitted_at = now(),
        approved_by = null, approved_at = now(), reject_reason = null, updated_at = now() where id = p_id;
      perform sales_log(q.lead_id, 'system', 'Báo giá ' || q.code || ' trong quy định — không cần duyệt');
    else
      update sales_quotes set status = 'pending', needs_approval = true, approval_hits = hits, submitted_by = auth.uid(), submitted_at = now(),
        reject_reason = null, updated_at = now() where id = p_id;
      perform sales_notify_approvers(hits, 'Báo giá chờ duyệt', q.code || ' · ' || q.title || ' — ' || (select string_agg(h->>'name', '; ') from jsonb_array_elements(hits) h),
        '/sales/quotes/' || p_id);
      perform sales_log(q.lead_id, 'system', 'Báo giá ' || q.code || ' gửi duyệt: ' || (select string_agg(h->>'name', '; ') from jsonb_array_elements(hits) h));
    end if;
  elsif p_action in ('approve','reject') then
    if q.status <> 'pending' then raise exception 'Báo giá không ở trạng thái chờ duyệt'; end if;
    if not sales_can_approve(q.approval_hits) then raise exception 'Không có quyền duyệt báo giá này (cần: %)',
      (select string_agg(distinct h->>'approver_role', ', ') from jsonb_array_elements(q.approval_hits) h); end if;
    if p_action = 'reject' then
      if nullif(btrim(p_reason), '') is null then raise exception 'Cần ghi lý do từ chối'; end if;
      update sales_quotes set status = 'rejected', reject_reason = p_reason, updated_at = now() where id = p_id;
    else
      update sales_quotes set status = 'approved', approved_by = auth.uid(), approved_at = now(), reject_reason = null, updated_at = now() where id = p_id;
    end if;
    perform notify(coalesce(q.submitted_by, q.owner_id), case when p_action = 'approve' then 'Báo giá đã duyệt' else 'Báo giá bị từ chối' end,
      q.code || coalesce(' · ' || p_reason, ''), '/sales/quotes/' || p_id);
    perform sales_log(q.lead_id, 'system', 'Báo giá ' || q.code || case when p_action = 'approve' then ' đã duyệt' else ' bị từ chối: ' || p_reason end);
  elsif p_action = 'recall' then
    perform sales_guard('sales','update');
    if q.status <> 'pending' then raise exception 'Chỉ rút lại được báo giá đang chờ duyệt'; end if;
    update sales_quotes set status = 'draft', updated_at = now() where id = p_id;
  elsif p_action = 'send' then
    perform sales_guard('sales','update');
    if q.status not in ('approved','sent') then raise exception 'Báo giá phải được duyệt (hoặc trong quy định) trước khi gửi khách'; end if;
    if q.customer_id is null then raise exception 'Báo giá chưa gắn khách hàng trong danh mục — bấm "Thêm vào danh mục khách" trước'; end if;
    update sales_quotes set status = 'sent', sent_at = coalesce(sent_at, now()), valid_until = coalesce(valid_until, quote_date + 15), erp_error = null, updated_at = now() where id = p_id;
    perform erp_enqueue('sales_quote', p_id);         -- ERPNext Quotation (submit)
    perform sales_log(q.lead_id, 'system', 'Đã gửi báo giá ' || q.code || ' cho khách');
  elsif p_action = 'won' then
    perform sales_guard('sales','update');
    if q.status not in ('approved','sent') then raise exception 'Chỉ báo giá đã duyệt/đã gửi mới chuyển "Thắng"'; end if;
    update sales_quotes set status = 'won', won_at = now(), updated_at = now() where id = p_id;
    perform sales_log(q.lead_id, 'system', 'Khách đồng ý báo giá ' || q.code);
  elsif p_action = 'lost' then
    perform sales_guard('sales','update');
    if q.status not in ('draft','pending','approved','sent','rejected') then raise exception 'Báo giá không còn mở'; end if;
    if nullif(btrim(p_reason), '') is null then raise exception 'Cần ghi lý do thua'; end if;
    update sales_quotes set status = 'lost', lost_reason = p_reason, updated_at = now() where id = p_id;
    perform sales_log(q.lead_id, 'system', 'Báo giá ' || q.code || ' thua: ' || p_reason);
  elsif p_action = 'revise' then
    perform sales_guard('sales','update');
    if q.status not in ('pending','approved','sent','rejected','lost') then raise exception 'Không tạo phiên bản mới từ trạng thái "%"', q.status; end if;
    base := regexp_replace(q.code, '-R\d+$', '');
    insert into sales_quotes(code, root_id, prev_id, version, lead_id, customer_id, project_id, title, contact_name, quote_date, valid_until,
      delivery_days, delivery_terms, payment_terms, payment_plan, warranty, note, owner_id)
    select base || '-R' || (select max(version) + 1 from sales_quotes where root_id = coalesce(q.root_id, q.id)),
      coalesce(q.root_id, q.id), q.id, (select max(version) + 1 from sales_quotes where root_id = coalesce(q.root_id, q.id)),
      q.lead_id, q.customer_id, q.project_id, q.title, q.contact_name, sales_today(), sales_today() + 15,
      q.delivery_days, q.delivery_terms, q.payment_terms, q.payment_plan, q.warranty, q.note, q.owner_id
    returning id into nid;
    insert into sales_quote_lines(quote_id, seq, product_id, description, specs, unit, qty, unit_price, discount_pct, vat_rate, ref_price, cost_price)
    select nid, seq, product_id, description, specs, unit, qty, unit_price, discount_pct, vat_rate,
      coalesce((select ref_price from products where id = l.product_id), l.ref_price), cost_price
    from sales_quote_lines l where quote_id = p_id;
    perform sales_quote_recalc(nid);
    update sales_quotes set status = 'superseded', updated_at = now() where id = p_id and status in ('pending','approved','sent','rejected');
    perform sales_log(q.lead_id, 'system', 'Tạo phiên bản mới của báo giá ' || q.code);
    return (select to_jsonb(v) from sales_quotes_v v where v.id = nid);
  elsif p_action = 'cancel' then
    perform sales_guard('sales','update');
    if q.status not in ('draft','rejected') then raise exception 'Chỉ huỷ được báo giá nháp / bị từ chối'; end if;
    update sales_quotes set status = 'cancelled', updated_at = now() where id = p_id;
  else raise exception 'Thao tác không hợp lệ: %', p_action;
  end if;
  return (select to_jsonb(v) from sales_quotes_v v where v.id = p_id);
end $$;

-- ============ Hợp đồng ============
create or replace function sales_contract_recalc(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v numeric; pct_sum numeric; last_id uuid; locked numeric;
begin
  update sales_contract_lines set amount = round(qty * unit_price * (1 - discount_pct / 100)),
    vat_amount = round(round(qty * unit_price * (1 - discount_pct / 100)) * vat_rate / 100),
    total = round(qty * unit_price * (1 - discount_pct / 100)) + round(round(qty * unit_price * (1 - discount_pct / 100)) * vat_rate / 100)
   where contract_id = p_id;
  update sales_contracts set
    subtotal = coalesce((select sum(amount) from sales_contract_lines where contract_id = p_id), 0),
    vat_total = coalesce((select sum(vat_amount) from sales_contract_lines where contract_id = p_id), 0),
    value = coalesce((select sum(total) from sales_contract_lines where contract_id = p_id), 0),
    updated_at = now()
  where id = p_id returning value into v;
  -- Đợt theo %: tính lại tiền; đợt cuối theo % nhận phần lẻ để tổng khớp giá trị HĐ. Đợt đã xuất HĐ/đã thu giữ nguyên.
  select coalesce(sum(amount), 0) into locked from contract_payment_terms where contract_id = p_id and status in ('invoiced','paid');
  update contract_payment_terms set amount = round(v * percent / 100), updated_at = now()
   where contract_id = p_id and percent is not null and status not in ('invoiced','paid');
  select sum(percent) into pct_sum from contract_payment_terms where contract_id = p_id and percent is not null;
  if abs(coalesce(pct_sum, 0) - 100) < 0.001 then
    select id into last_id from contract_payment_terms where contract_id = p_id and percent is not null and status not in ('invoiced','paid') order by seq desc limit 1;
    if last_id is not null then
      update contract_payment_terms set amount = v - coalesce((select sum(amount) from contract_payment_terms where contract_id = p_id and id <> last_id), 0)
       where id = last_id;
    end if;
  end if;
end $$;
revoke all on function sales_contract_recalc(uuid) from public, anon, authenticated;

create or replace function sales_contract_set_terms(p_id uuid, p_terms jsonb, p_amendment uuid default null) returns void
language plpgsql security definer set search_path = public as $$
declare x jsonb; n int; v numeric;
begin
  select value into v from sales_contracts where id = p_id;
  delete from contract_payment_terms where contract_id = p_id and status not in ('invoiced','paid');
  select coalesce(max(seq), 0) into n from contract_payment_terms where contract_id = p_id;
  for x in select value from jsonb_array_elements(coalesce(p_terms, '[]')) loop
    if nullif(x->>'id','') is not null and exists (select 1 from contract_payment_terms where id = (x->>'id')::uuid and status in ('invoiced','paid')) then
      continue;                                            -- đợt đã xuất hoá đơn / đã thu: giữ nguyên
    end if;
    n := n + 1;
    insert into contract_payment_terms(contract_id, seq, name, percent, amount, trigger_event, trigger_note, due_days, due_date, amendment_id)
    values (p_id, n, coalesce(nullif(btrim(x->>'name'),''), 'Đợt ' || n), nullif(x->>'percent','')::numeric,
      coalesce(nullif(x->>'amount','')::numeric, round(coalesce(v, 0) * coalesce(nullif(x->>'percent','')::numeric, 0) / 100)),
      coalesce(nullif(x->>'trigger_event',''), nullif(x->>'trigger',''), 'other'), nullif(x->>'trigger_note',''),
      coalesce(nullif(x->>'due_days','')::int, 0), nullif(x->>'due_date','')::date, p_amendment);
  end loop;
end $$;
revoke all on function sales_contract_set_terms(uuid,jsonb,uuid) from public, anon, authenticated;

create or replace function sales_contract_from_quote(p_quote uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare q sales_quotes; cid uuid;
begin
  perform sales_guard('sales','create');
  perform sales_guard('sales.prices','view');
  select * into q from sales_quotes where id = p_quote for update;
  if not found then raise exception 'Không thấy báo giá'; end if;
  select id into cid from sales_contracts where quote_id = p_quote and status not in ('rejected','cancelled') limit 1;
  if cid is not null then return cid; end if;
  if q.status not in ('approved','sent','won') then raise exception 'Chỉ lập hợp đồng từ báo giá đã duyệt / đã gửi khách'; end if;
  if q.customer_id is null then raise exception 'Báo giá chưa gắn khách hàng trong danh mục'; end if;
  insert into sales_contracts(title, customer_id, kind, quote_id, lead_id, status, delivery_date, delivery_terms, payment_terms_text, warranty, note, owner_id, created_by)
  values (q.title, q.customer_id, 'Hợp đồng mua bán', q.id, q.lead_id, 'draft', sales_today() + coalesce(q.delivery_days, 30), q.delivery_terms,
          q.payment_terms, q.warranty, q.note, coalesce(q.owner_id, auth.uid()), auth.uid())
  returning id into cid;
  insert into sales_contract_lines(contract_id, seq, quote_line_id, product_id, description, specs, unit, qty, unit_price, discount_pct, vat_rate)
  select cid, seq, id, product_id, description, specs, unit, qty, unit_price, discount_pct, vat_rate from sales_quote_lines where quote_id = p_quote order by seq;
  perform sales_contract_recalc(cid);
  perform sales_contract_set_terms(cid, (select jsonb_agg(e || jsonb_build_object('trigger_event', e->>'trigger')) from jsonb_array_elements(q.payment_plan) e));
  perform sales_contract_recalc(cid);
  update sales_quotes set status = 'won', won_at = coalesce(won_at, now()), updated_at = now() where id = p_quote and status in ('approved','sent');
  perform sales_log(q.lead_id, 'system', 'Lập hợp đồng ' || (select code from sales_contracts where id = cid) || ' từ báo giá ' || q.code);
  return cid;
end $$;

create or replace function sales_contract_save(p_id uuid, p_head jsonb, p_lines jsonb default null, p_terms jsonb default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare c sales_contracts; x jsonb; n int := 0;
begin
  perform sales_guard('sales', case when p_id is null then 'create' else 'update' end);
  perform sales_guard('sales.prices','view');
  if p_id is null then
    if nullif(p_head->>'customer_id','') is null then raise exception 'Chọn khách hàng'; end if;
    insert into sales_contracts(title, customer_id, kind, status, owner_id, created_by)
    values (coalesce(nullif(btrim(p_head->>'title'),''), 'Hợp đồng'), (p_head->>'customer_id')::uuid, coalesce(nullif(p_head->>'kind',''), 'Hợp đồng mua bán'),
            'draft', coalesce(nullif(p_head->>'owner_id','')::uuid, auth.uid()), auth.uid())
    returning * into c;
  else
    select * into c from sales_contracts where id = p_id for update;
    if not found then raise exception 'Không thấy hợp đồng'; end if;
    if c.status in ('active','closed','expired') then raise exception 'Hợp đồng % đã duyệt — chỉ thay đổi qua phụ lục', c.code; end if;
    if c.status not in ('draft','rejected') then raise exception 'Hợp đồng % đang chờ duyệt — rút lại trước khi sửa', c.code; end if;
  end if;
  update sales_contracts set
    title = coalesce(nullif(btrim(p_head->>'title'),''), title),
    customer_id = coalesce(nullif(p_head->>'customer_id','')::uuid, customer_id),
    kind = coalesce(nullif(p_head->>'kind',''), kind),
    valid_from = case when p_head ? 'valid_from' then nullif(p_head->>'valid_from','')::date else valid_from end,
    valid_to = case when p_head ? 'valid_to' then nullif(p_head->>'valid_to','')::date else valid_to end,
    signed_date = case when p_head ? 'signed_date' then nullif(p_head->>'signed_date','')::date else signed_date end,
    delivery_date = case when p_head ? 'delivery_date' then nullif(p_head->>'delivery_date','')::date else delivery_date end,
    delivery_terms = case when p_head ? 'delivery_terms' then nullif(p_head->>'delivery_terms','') else delivery_terms end,
    payment_terms_text = case when p_head ? 'payment_terms_text' then nullif(p_head->>'payment_terms_text','') else payment_terms_text end,
    warranty = case when p_head ? 'warranty' then nullif(p_head->>'warranty','') else warranty end,
    note = case when p_head ? 'note' then nullif(p_head->>'note','') else note end,
    file_path = case when p_head ? 'file_path' then nullif(p_head->>'file_path','') else file_path end,
    owner_id = coalesce(nullif(p_head->>'owner_id','')::uuid, owner_id),
    status = 'draft', updated_at = now()
  where id = c.id;
  if p_lines is not null then
    delete from sales_contract_lines where contract_id = c.id;
    for x in select value from jsonb_array_elements(p_lines) loop
      n := n + 1;
      if coalesce(nullif(x->>'qty','')::numeric, 0) <= 0 then raise exception 'Dòng %: số lượng phải > 0', n; end if;
      insert into sales_contract_lines(id, contract_id, seq, quote_line_id, product_id, description, specs, unit, qty, unit_price, discount_pct, vat_rate)
      values (coalesce(nullif(x->>'id','')::uuid, gen_random_uuid()), c.id, n, nullif(x->>'quote_line_id','')::uuid, nullif(x->>'product_id','')::uuid,
        coalesce(nullif(btrim(x->>'description'),''), (select name from products where id = nullif(x->>'product_id','')::uuid), 'Hàng hoá'),
        nullif(x->>'specs',''), coalesce(nullif(x->>'unit',''), 'bộ'), (x->>'qty')::numeric, coalesce(nullif(x->>'unit_price','')::numeric, 0),
        coalesce(nullif(x->>'discount_pct','')::numeric, 0), coalesce(nullif(x->>'vat_rate','')::numeric, 10));
    end loop;
  end if;
  perform sales_contract_recalc(c.id);
  if p_terms is not null then perform sales_contract_set_terms(c.id, p_terms); perform sales_contract_recalc(c.id); end if;
  return c.id;
end $$;

-- HĐ duyệt → dự án DA-YYYY-NNNN (mỗi dòng sản phẩm 1 dự án) + T0–T9 (T0–T2 xong) + đơn bán → ERPNext + báo Kỹ thuật
create or replace function sales_contract_activate(p_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare c sales_contracts; l record; pid uuid; first_pid uuid; so uuid; cust text; ld sales_leads; q sales_quotes; codes text := '';
  t0 date; t1 date; today date := sales_today();
begin
  select * into c from sales_contracts where id = p_id for update;
  if c.status <> 'active' then raise exception 'Hợp đồng chưa duyệt'; end if;
  if c.project_id is not null then return c.project_id; end if;                    -- đã kích hoạt
  select name into cust from partners where id = c.customer_id;
  select * into ld from sales_leads where id = c.lead_id;
  select * into q from sales_quotes where id = c.quote_id;
  t0 := coalesce((ld.created_at at time zone 'Asia/Ho_Chi_Minh')::date, (q.created_at at time zone 'Asia/Ho_Chi_Minh')::date, today);
  t1 := coalesce(q.quote_date, t0);
  for l in select cl.*, p.name as product_name from sales_contract_lines cl left join products p on p.id = cl.product_id
            where cl.contract_id = p_id order by cl.seq loop
    if l.product_id is null and first_pid is not null then
      update sales_contract_lines set project_id = first_pid where id = l.id;      -- dòng dịch vụ/phụ kiện đi theo đơn chính
      continue;
    end if;
    insert into projects(name, customer_id, product_id, qty, due_date, kind, status, owner_id, contract_id, lead_id, situation)
    values (left(coalesce(l.product_name, l.description) || ' — ' || coalesce(cust, ''), 200), c.customer_id, l.product_id, l.qty, c.delivery_date,
            'Đơn bán', 'waiting_tech', c.owner_id, p_id, c.lead_id, 'Chờ Kỹ thuật lập bản vẽ (T3) — HĐ ' || c.code)
    returning id into pid;
    perform sales_apply_t_template(pid);
    update project_steps set progress = 100, source = 'sales', done_by = c.approved_by, updated_at = now(),
      actual_start = case seq when 0 then t0 when 1 then t1 else coalesce(c.signed_date, today) end,
      actual_end = case seq when 0 then t0 when 1 then t1 else coalesce(c.signed_date, today) end,
      note = case seq when 0 then coalesce(ld.code, 'Yêu cầu khách') when 1 then coalesce(q.code, 'Báo giá') else c.code end
     where project_id = pid and seq in (0,1,2);
    update project_steps set plan_end = c.delivery_date where project_id = pid and seq = 9;
    update sales_contract_lines set project_id = pid where id = l.id;
    first_pid := coalesce(first_pid, pid);
    codes := codes || case when codes = '' then '' else ', ' end || (select code from projects where id = pid);
  end loop;
  if first_pid is null then raise exception 'Hợp đồng chưa có dòng hàng'; end if;
  update sales_contracts set project_id = first_pid, activated_at = now(), signed_date = coalesce(signed_date, today) where id = p_id;
  -- Đơn bán (Sales Order) theo hợp đồng
  insert into sales_orders(contract_id, customer_id, order_date, due_date, status, total, subtotal, vat_total, note, project_id, quote_id, delivery_terms, created_by)
  values (p_id, c.customer_id, today, c.delivery_date, 'confirmed', c.value, c.subtotal, c.vat_total, 'Theo HĐ ' || c.code, first_pid, c.quote_id, c.delivery_terms, c.approved_by)
  returning id into so;
  insert into sales_order_lines(order_id, seq, contract_line_id, product_id, description, qty, unit_price, unit, discount_pct, vat_rate, amount, vat_amount, project_id)
  select so, seq, id, product_id, description, qty, unit_price, unit, discount_pct, vat_rate, amount, vat_amount, project_id
    from sales_contract_lines where contract_id = p_id order by seq;
  update projects set sales_order_id = so where contract_id = p_id;
  update sales_orders set erp_status = 'posting' where id = so;
  perform erp_enqueue('sales_order', so);                                           -- ERPNext Sales Order (submit, gắn Project)
  -- Yêu cầu khách → thắng; báo giá → thắng
  if ld.id is not null then
    update sales_leads set status = 'won', project_id = first_pid, won_at = now(), closed_at = now(), updated_at = now() where id = ld.id;
    perform sales_log(ld.id, 'status', 'Thắng — HĐ ' || c.code || ' đã duyệt, mã đơn ' || codes);
  end if;
  update sales_quotes set status = 'won', won_at = coalesce(won_at, now()) where id = c.quote_id and status in ('approved','sent');
  perform sales_terms_trigger(p_id, 'contract_signed');
  -- Thông báo Kỹ thuật lập bản vẽ (T3) + người phụ trách
  perform notify(p.id, 'Đơn mới ' || codes || ' — cần bản vẽ (T3)', c.title || ' · ' || coalesce(cust, '') || ' · hạn giao ' || coalesce(to_char(c.delivery_date, 'DD/MM/YYYY'), '—'),
                 '/sales/projects/' || first_pid)
    from profiles p where p.active and (p.role_id = 'engineer' or exists (select 1 from role_permissions r where r.role_id = p.role_id
      and r.module = 'engineering' and r.action in ('create','update') and r.allowed and r.role_id not in ('admin')));
  if c.owner_id is not null then
    perform notify(c.owner_id, 'HĐ ' || c.code || ' đã duyệt', 'Đã tạo đơn ' || codes || ' và đơn bán ' || (select code from sales_orders where id = so), '/sales/projects/' || first_pid);
  end if;
  return first_pid;
end $$;
revoke all on function sales_contract_activate(uuid) from public, anon, authenticated;

create or replace function sales_contract_action(p_id uuid, p_action text, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c sales_contracts; hits jsonb; tsum numeric; dep numeric;
begin
  select * into c from sales_contracts where id = p_id for update;
  if not found then raise exception 'Không thấy hợp đồng'; end if;
  if p_action = 'submit' then
    perform sales_guard('sales','update');
    if c.status not in ('draft','rejected') then raise exception 'Chỉ gửi duyệt được hợp đồng nháp'; end if;
    if not exists (select 1 from sales_contract_lines where contract_id = p_id) or c.value <= 0 then raise exception 'Hợp đồng chưa có dòng hàng / giá trị'; end if;
    if c.delivery_date is null then raise exception 'Nhập hạn giao hàng'; end if;
    select coalesce(sum(amount), 0) into tsum from contract_payment_terms where contract_id = p_id;
    if not exists (select 1 from contract_payment_terms where contract_id = p_id) then raise exception 'Nhập các đợt thanh toán'; end if;
    if abs(tsum - c.value) > 1 then raise exception 'Tổng các đợt thanh toán (% đ) khác giá trị hợp đồng (% đ)', tsum, c.value; end if;
    select coalesce(round(100 * sum(amount) / nullif(c.value, 0), 2), 0) into dep from contract_payment_terms where contract_id = p_id and trigger_event = 'contract_signed';
    hits := sales_eval_rules('contract',
      (select coalesce(jsonb_agg(jsonb_build_object('description', l.description, 'unit_price', l.unit_price, 'discount_pct', l.discount_pct,
         'ref_price', (select ref_price from products where id = l.product_id), 'cost_price', ql.cost_price)), '[]')
         from sales_contract_lines l left join sales_quote_lines ql on ql.id = l.quote_line_id where l.contract_id = p_id), c.value, dep);
    update sales_contracts set status = 'pending', approval_hits = hits, submitted_by = auth.uid(), submitted_at = now(), reject_reason = null, updated_at = now() where id = p_id;
    if jsonb_array_length(hits) = 0 then
      update sales_contracts set status = 'active', approved_by = auth.uid(), approved_at = now() where id = p_id;
      perform sales_contract_activate(p_id);
    else
      perform sales_notify_approvers(hits, 'Hợp đồng chờ duyệt', c.code || ' · ' || c.title, '/sales/contracts/' || p_id);
    end if;
  elsif p_action in ('approve','reject') then
    if c.status <> 'pending' then raise exception 'Hợp đồng không ở trạng thái chờ duyệt'; end if;
    if not sales_can_approve(c.approval_hits) then raise exception 'Không có quyền duyệt hợp đồng'; end if;
    if p_action = 'reject' then
      if nullif(btrim(p_reason), '') is null then raise exception 'Cần ghi lý do từ chối'; end if;
      update sales_contracts set status = 'rejected', reject_reason = p_reason, updated_at = now() where id = p_id;
    else
      update sales_contracts set status = 'active', approved_by = auth.uid(), approved_at = now(), reject_reason = null, updated_at = now() where id = p_id;
      perform sales_contract_activate(p_id);
    end if;
    perform notify(coalesce(c.submitted_by, c.owner_id), case when p_action = 'approve' then 'Hợp đồng đã duyệt' else 'Hợp đồng bị từ chối' end,
      c.code || coalesce(' · ' || p_reason, ''), '/sales/contracts/' || p_id);
  elsif p_action = 'recall' then
    perform sales_guard('sales','update');
    if c.status <> 'pending' then raise exception 'Chỉ rút lại được hợp đồng đang chờ duyệt'; end if;
    update sales_contracts set status = 'draft', updated_at = now() where id = p_id;
  elsif p_action = 'cancel' then
    perform sales_guard('sales','update');
    if c.status not in ('draft','rejected','pending') then raise exception 'Hợp đồng đã duyệt không huỷ được ở đây (cần phụ lục thanh lý)'; end if;
    update sales_contracts set status = 'cancelled', reject_reason = coalesce(p_reason, reject_reason), updated_at = now() where id = p_id;
  elsif p_action = 'close' then
    if not (is_admin() or has_perm('sales','approve')) then raise exception 'Không có quyền đóng hợp đồng'; end if;
    if c.status <> 'active' then raise exception 'Chỉ đóng được hợp đồng đang hiệu lực'; end if;
    update sales_contracts set status = 'closed', updated_at = now() where id = p_id;
  else raise exception 'Thao tác không hợp lệ: %', p_action;
  end if;
  return (select to_jsonb(v) from sales_contracts_v v where v.id = p_id);
end $$;

-- RPC cũ (nút duyệt ở danh sách hợp đồng) → dùng luồng mới
create or replace function decide_contract(p_id uuid, p_approve boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform sales_contract_action(p_id, case when p_approve then 'approve' else 'reject' end, case when p_approve then null else 'Từ chối từ danh sách' end);
end $$;

-- ============ Phụ lục hợp đồng ============
create or replace function sales_amendment_new_value(p_lines jsonb) returns numeric language sql immutable as $$
  select coalesce(sum(round(round((x->>'qty')::numeric * (x->>'unit_price')::numeric * (1 - coalesce((x->>'discount_pct')::numeric, 0) / 100))
                       * (1 + coalesce((x->>'vat_rate')::numeric, 10) / 100))), 0)
  from jsonb_array_elements(coalesce(p_lines, '[]')) x;
$$;

create or replace function sales_amendment_save(p_id uuid, p_contract uuid, p_head jsonb, p_lines jsonb default null, p_terms jsonb default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare a sales_contract_amendments; c sales_contracts; x jsonb; id_ uuid; nv numeric;
begin
  perform sales_guard('sales', case when p_id is null then 'create' else 'update' end);
  perform sales_guard('sales.prices','view');
  if p_id is not null then
    select * into a from sales_contract_amendments where id = p_id for update;
    if not found then raise exception 'Không thấy phụ lục'; end if;
    if a.status not in ('draft','rejected') then raise exception 'Phụ lục không còn ở trạng thái nháp'; end if;
  end if;
  select * into c from sales_contracts where id = coalesce(a.contract_id, p_contract);
  if c.status <> 'active' then raise exception 'Chỉ lập phụ lục cho hợp đồng đang hiệu lực'; end if;
  -- dòng giữ "id" của dòng HĐ cũ; dòng đã giao không được giảm dưới số đã giao / không được xoá
  if p_lines is not null then
    if jsonb_array_length(p_lines) = 0 then raise exception 'Phụ lục phải còn ít nhất một dòng hàng'; end if;
    for x in select value from jsonb_array_elements(p_lines) loop
      if coalesce(nullif(x->>'qty','')::numeric, 0) <= 0 then raise exception 'Số lượng phải > 0'; end if;
      if nullif(x->>'id','') is not null and (x->>'qty')::numeric < coalesce((select sum(delivered_qty) from sales_order_lines where contract_line_id = (x->>'id')::uuid), 0) then
        raise exception 'Dòng "%" đã giao nhiều hơn số lượng mới', x->>'description';
      end if;
    end loop;
    if exists (select 1 from sales_contract_lines cl join sales_order_lines sl on sl.contract_line_id = cl.id
                where cl.contract_id = c.id and sl.delivered_qty > 0
                  and not exists (select 1 from jsonb_array_elements(p_lines) y where nullif(y->>'id','')::uuid = cl.id)) then
      raise exception 'Không bỏ được dòng hàng đã giao';
    end if;
  end if;
  nv := case when p_lines is null then c.value else sales_amendment_new_value(p_lines) end;
  if p_id is null then
    insert into sales_contract_amendments(contract_id, no, title, reason, new_delivery_date, scope_note, lines, terms, old_value, new_value)
    values (c.id, coalesce((select max(no) from sales_contract_amendments where contract_id = c.id), 0) + 1,
            coalesce(nullif(btrim(p_head->>'title'),''), 'Phụ lục'), nullif(p_head->>'reason',''), nullif(p_head->>'new_delivery_date','')::date,
            nullif(p_head->>'scope_note',''), p_lines, p_terms, c.value, nv)
    returning id into id_;
  else
    update sales_contract_amendments set title = coalesce(nullif(btrim(p_head->>'title'),''), title), reason = nullif(p_head->>'reason',''),
      new_delivery_date = nullif(p_head->>'new_delivery_date','')::date, scope_note = nullif(p_head->>'scope_note',''),
      lines = p_lines, terms = p_terms, old_value = c.value, new_value = nv, status = 'draft', updated_at = now()
    where id = p_id;
    id_ := p_id;
  end if;
  return id_;
end $$;

create or replace function sales_amendment_apply(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare a sales_contract_amendments; c sales_contracts; x jsonb; lid uuid; so uuid; n int := 0; tsum numeric;
begin
  select * into a from sales_contract_amendments where id = p_id for update;
  select * into c from sales_contracts where id = a.contract_id for update;
  perform set_config('alda.sales_amend', '1', true);
  update sales_contract_amendments set before_snapshot = jsonb_build_object('contract', to_jsonb(c),
    'lines', (select jsonb_agg(to_jsonb(l) order by seq) from sales_contract_lines l where contract_id = c.id),
    'terms', (select jsonb_agg(to_jsonb(t) order by seq) from contract_payment_terms t where contract_id = c.id)) where id = p_id;
  select id into so from sales_orders where contract_id = c.id and status <> 'cancelled' order by created_at limit 1;
  if a.lines is not null then
    -- dòng bị bỏ
    delete from sales_order_lines where contract_line_id in (select id from sales_contract_lines where contract_id = c.id
      and id not in (select nullif(y->>'id','')::uuid from jsonb_array_elements(a.lines) y where nullif(y->>'id','') is not null));
    delete from sales_contract_lines where contract_id = c.id
      and id not in (select nullif(y->>'id','')::uuid from jsonb_array_elements(a.lines) y where nullif(y->>'id','') is not null);
    for x in select value from jsonb_array_elements(a.lines) loop
      n := n + 1;
      lid := nullif(x->>'id','')::uuid;
      if lid is not null and exists (select 1 from sales_contract_lines where id = lid and contract_id = c.id) then
        update sales_contract_lines set seq = n, product_id = nullif(x->>'product_id','')::uuid, description = coalesce(nullif(btrim(x->>'description'),''), description),
          specs = nullif(x->>'specs',''), unit = coalesce(nullif(x->>'unit',''), unit), qty = (x->>'qty')::numeric,
          unit_price = coalesce(nullif(x->>'unit_price','')::numeric, 0), discount_pct = coalesce(nullif(x->>'discount_pct','')::numeric, 0),
          vat_rate = coalesce(nullif(x->>'vat_rate','')::numeric, 10)
        where id = lid;
      else
        insert into sales_contract_lines(contract_id, seq, product_id, description, specs, unit, qty, unit_price, discount_pct, vat_rate, project_id)
        values (c.id, n, nullif(x->>'product_id','')::uuid,
          coalesce(nullif(btrim(x->>'description'),''), (select name from products where id = nullif(x->>'product_id','')::uuid), 'Hàng hoá'),
          nullif(x->>'specs',''), coalesce(nullif(x->>'unit',''), 'bộ'), (x->>'qty')::numeric, coalesce(nullif(x->>'unit_price','')::numeric, 0),
          coalesce(nullif(x->>'discount_pct','')::numeric, 0), coalesce(nullif(x->>'vat_rate','')::numeric, 10), c.project_id)
        returning id into lid;
      end if;
    end loop;
  end if;
  perform sales_contract_recalc(c.id);
  if a.terms is not null then perform sales_contract_set_terms(c.id, a.terms, p_id); perform sales_contract_recalc(c.id); end if;
  select coalesce(sum(amount), 0) into tsum from contract_payment_terms where contract_id = c.id;
  if abs(tsum - (select value from sales_contracts where id = c.id)) > 1 then
    raise exception 'Sau phụ lục, tổng đợt thanh toán (% đ) khác giá trị HĐ mới (% đ) — nhập lại đợt thanh toán trong phụ lục', tsum, (select value from sales_contracts where id = c.id);
  end if;
  if a.new_delivery_date is not null then
    update sales_contracts set delivery_date = a.new_delivery_date where id = c.id;
    update projects set due_date = a.new_delivery_date where contract_id = c.id;
    update project_steps set plan_end = a.new_delivery_date where seq = 9 and project_id in (select id from projects where contract_id = c.id);
    update sales_orders set due_date = a.new_delivery_date where contract_id = c.id;
  end if;
  -- Đồng bộ đơn bán + số lượng dự án
  if so is not null then
    update sales_order_lines sl set seq = cl.seq, product_id = cl.product_id, description = cl.description, qty = cl.qty, unit_price = cl.unit_price,
      unit = cl.unit, discount_pct = cl.discount_pct, vat_rate = cl.vat_rate, amount = cl.amount, vat_amount = cl.vat_amount, project_id = cl.project_id
     from sales_contract_lines cl where sl.contract_line_id = cl.id and sl.order_id = so;
    insert into sales_order_lines(order_id, seq, contract_line_id, product_id, description, qty, unit_price, unit, discount_pct, vat_rate, amount, vat_amount, project_id)
    select so, cl.seq, cl.id, cl.product_id, cl.description, cl.qty, cl.unit_price, cl.unit, cl.discount_pct, cl.vat_rate, cl.amount, cl.vat_amount, cl.project_id
      from sales_contract_lines cl where cl.contract_id = c.id and not exists (select 1 from sales_order_lines s where s.contract_line_id = cl.id);
    update sales_orders o set total = x.value, subtotal = x.subtotal, vat_total = x.vat_total, updated_at = now(), erp_status = 'posting', erp_error = null
      from sales_contracts x where x.id = c.id and o.id = so;
    perform erp_enqueue('sales_order', so);
  end if;
  update projects p set qty = cl.qty from sales_contract_lines cl
   where cl.contract_id = c.id and cl.project_id = p.id and cl.product_id = p.product_id;
  update sales_contract_amendments set status = 'approved', approved_by = auth.uid(), approved_at = now(), updated_at = now(),
    new_value = (select value from sales_contracts where id = c.id) where id = p_id;
  perform set_config('alda.sales_amend', '', true);
  -- báo Kỹ thuật khi đổi phạm vi / hạn giao
  if a.lines is not null or a.scope_note is not null or a.new_delivery_date is not null then
    perform notify(p.id, 'Phụ lục ' || a.code || ' — HĐ ' || c.code || ' thay đổi',
      concat_ws(' · ', a.title, case when a.new_delivery_date is not null then 'hạn giao mới ' || to_char(a.new_delivery_date, 'DD/MM/YYYY') end, a.scope_note),
      '/sales/projects/' || c.project_id)
      from profiles p where p.active and (p.role_id = 'engineer' or p.id = c.owner_id);
  end if;
end $$;
revoke all on function sales_amendment_apply(uuid) from public, anon, authenticated;

create or replace function sales_amendment_action(p_id uuid, p_action text, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a sales_contract_amendments; hits jsonb; c sales_contracts; dep numeric;
begin
  select * into a from sales_contract_amendments where id = p_id for update;
  if not found then raise exception 'Không thấy phụ lục'; end if;
  select * into c from sales_contracts where id = a.contract_id;
  if p_action = 'submit' then
    perform sales_guard('sales','update');
    if a.status not in ('draft','rejected') then raise exception 'Chỉ gửi duyệt được phụ lục nháp'; end if;
    if a.lines is null and a.terms is null and a.new_delivery_date is null and a.scope_note is null then raise exception 'Phụ lục chưa có thay đổi nào'; end if;
    if a.lines is not null and a.terms is null and abs(coalesce(a.new_value, 0) - c.value) > 1
       and exists (select 1 from contract_payment_terms where contract_id = c.id and (percent is null or status in ('invoiced','paid'))) then
      raise exception 'Giá trị HĐ thay đổi — cần nhập lại các đợt thanh toán trong phụ lục';
    end if;
    dep := coalesce((select round(100 * sum(coalesce(nullif(t->>'amount','')::numeric, a.new_value * (t->>'percent')::numeric / 100)) / nullif(a.new_value, 0), 2)
                     from jsonb_array_elements(a.terms) t where coalesce(t->>'trigger_event', t->>'trigger') = 'contract_signed'), 100);
    hits := sales_eval_rules('amendment',
      (select coalesce(jsonb_agg(jsonb_build_object('description', x->>'description', 'unit_price', x->>'unit_price', 'discount_pct', x->>'discount_pct',
         'ref_price', (select ref_price from products where id = nullif(x->>'product_id','')::uuid))), '[]') from jsonb_array_elements(coalesce(a.lines,'[]')) x),
      a.new_value, dep);
    update sales_contract_amendments set status = 'pending', approval_hits = hits, submitted_by = auth.uid(), submitted_at = now(), reject_reason = null, updated_at = now() where id = p_id;
    if jsonb_array_length(hits) = 0 then perform sales_amendment_apply(p_id);
    else perform sales_notify_approvers(hits, 'Phụ lục chờ duyệt', a.code || ' · HĐ ' || c.code || ' · ' || a.title, '/sales/contracts/' || c.id);
    end if;
  elsif p_action in ('approve','reject') then
    if a.status <> 'pending' then raise exception 'Phụ lục không ở trạng thái chờ duyệt'; end if;
    if not sales_can_approve(a.approval_hits) then raise exception 'Không có quyền duyệt phụ lục'; end if;
    if p_action = 'reject' then
      if nullif(btrim(p_reason), '') is null then raise exception 'Cần ghi lý do từ chối'; end if;
      update sales_contract_amendments set status = 'rejected', reject_reason = p_reason, updated_at = now() where id = p_id;
    else
      perform sales_amendment_apply(p_id);
    end if;
    perform notify(coalesce(a.submitted_by, a.created_by), case when p_action = 'approve' then 'Phụ lục đã duyệt' else 'Phụ lục bị từ chối' end,
      a.code || coalesce(' · ' || p_reason, ''), '/sales/contracts/' || c.id);
  elsif p_action = 'recall' then
    perform sales_guard('sales','update');
    if a.status <> 'pending' then raise exception 'Chỉ rút lại được phụ lục đang chờ duyệt'; end if;
    update sales_contract_amendments set status = 'draft', updated_at = now() where id = p_id;
  elsif p_action = 'cancel' then
    perform sales_guard('sales','update');
    if a.status not in ('draft','rejected') then raise exception 'Chỉ huỷ được phụ lục nháp'; end if;
    update sales_contract_amendments set status = 'cancelled', updated_at = now() where id = p_id;
  else raise exception 'Thao tác không hợp lệ: %', p_action;
  end if;
  return (select to_jsonb(x) from sales_contract_amendments x where x.id = p_id);
end $$;

-- Bán hàng ghi nhận mốc thanh toán xảy ra (vd nghiệm thu) → đợt chuyển "tới hạn"
create or replace function sales_payment_term_trigger(p_term uuid, p_date date default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t contract_payment_terms;
begin
  perform sales_guard('sales','update');
  select * into t from contract_payment_terms where id = p_term for update;
  if not found then raise exception 'Không thấy đợt thanh toán'; end if;
  if t.status <> 'pending' then raise exception 'Đợt này đã tới hạn / đã xử lý'; end if;
  if (select status from sales_contracts where id = t.contract_id) <> 'active' then raise exception 'Hợp đồng chưa hiệu lực'; end if;
  update contract_payment_terms set status = 'due', triggered_at = coalesce(p_date::timestamptz, now()),
    due_date = coalesce(due_date, coalesce(p_date, sales_today()) + due_days), updated_at = now() where id = p_term returning * into t;
  return to_jsonb(t);
end $$;

-- ============ Giao hàng (KHÔNG trả về giá) ============
create or replace function sales_fg_on_hand(p_product uuid, p_wh uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(qty), 0) from product_ledger where product_id = p_product and warehouse_id = p_wh;
$$;
revoke all on function sales_fg_on_hand(uuid,uuid) from public, anon, authenticated;

-- Số đã nằm trên phiếu giao chưa ghi sổ ERPNext (đang giữ chỗ)
create or replace function sales_open_delivery_qty(p_so_line uuid, p_except uuid default null) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(l.qty), 0) from sales_delivery_lines l join sales_deliveries d on d.id = l.delivery_id
   where l.so_line_id = p_so_line and d.status <> 'cancelled' and d.erp_status <> 'posted' and d.id is distinct from p_except;
$$;
revoke all on function sales_open_delivery_qty(uuid,uuid) from public, anon, authenticated;

create or replace function sales_deliverable(p_so uuid, p_warehouse uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare wh uuid := coalesce(p_warehouse, (select id from warehouses where code = 'KHO TP'));
begin
  perform sales_guard('sales.delivery','create');
  return jsonb_build_object(
    'order', (select jsonb_build_object('id', o.id, 'code', o.code, 'status', o.status, 'customer_name', c.name, 'project_code', p.code,
                'due_date', o.due_date, 'ship_to', o.ship_to, 'erp_name', o.erp_name)
              from sales_orders o left join partners c on c.id = o.customer_id left join projects p on p.id = o.project_id where o.id = p_so),
    'warehouse_id', wh,
    'lines', coalesce((select jsonb_agg(jsonb_build_object('so_line_id', l.id, 'product_id', l.product_id, 'product_code', pr.code,
        'description', l.description, 'unit', l.unit, 'qty', l.qty, 'delivered_qty', l.delivered_qty,
        'open_qty', sales_open_delivery_qty(l.id), 'remaining', greatest(0, l.qty - l.delivered_qty - sales_open_delivery_qty(l.id)),
        'on_hand', case when l.product_id is not null then sales_fg_on_hand(l.product_id, wh) end, 'project_code', pj.code) order by l.seq)
      from sales_order_lines l left join products pr on pr.id = l.product_id left join projects pj on pj.id = l.project_id where l.order_id = p_so), '[]'));
end $$;

create or replace function sales_delivery_save(p_id uuid, p_head jsonb, p_lines jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare d sales_deliveries; o sales_orders; x jsonb; sl sales_order_lines; rem numeric; avail numeric; id_ uuid; wh uuid; drv uuid; is_new boolean := p_id is null;
begin
  perform sales_guard('sales.delivery','create');
  if p_id is not null then
    select * into d from sales_deliveries where id = p_id for update;
    if not found then raise exception 'Không thấy phiếu giao'; end if;
    if d.status <> 'ready' then raise exception 'Phiếu giao % đã xuất phát / đã giao — không sửa được', d.code; end if;
  end if;
  select * into o from sales_orders where id = coalesce(d.sales_order_id, nullif(p_head->>'sales_order_id','')::uuid);
  if not found then raise exception 'Chọn đơn bán'; end if;
  if o.status not in ('confirmed','producing','delivered') then raise exception 'Đơn bán % không ở trạng thái giao được', o.code; end if;
  wh := coalesce(nullif(p_head->>'warehouse_id','')::uuid, d.warehouse_id, (select id from warehouses where code = 'KHO TP'));
  drv := case when p_head ? 'driver_id' then nullif(p_head->>'driver_id','')::uuid else d.driver_id end;
  if drv is not null and not exists (select 1 from profiles where id = drv and active) then raise exception 'Lái xe không hợp lệ'; end if;
  if p_id is null then
    insert into sales_deliveries(sales_order_id, customer_id, project_id, warehouse_id, planned_date, vehicle_no, driver_id, ship_to, contact_name, contact_phone, note)
    values (o.id, o.customer_id, o.project_id, wh, coalesce(nullif(p_head->>'planned_date','')::date, sales_today()), nullif(p_head->>'vehicle_no',''), drv,
            coalesce(nullif(p_head->>'ship_to',''), o.ship_to), nullif(p_head->>'contact_name',''), nullif(p_head->>'contact_phone',''), nullif(p_head->>'note',''))
    returning * into d;
  else
    update sales_deliveries set warehouse_id = wh, driver_id = drv,
      planned_date = coalesce(nullif(p_head->>'planned_date','')::date, planned_date),
      vehicle_no = case when p_head ? 'vehicle_no' then nullif(p_head->>'vehicle_no','') else vehicle_no end,
      ship_to = case when p_head ? 'ship_to' then nullif(p_head->>'ship_to','') else ship_to end,
      contact_name = case when p_head ? 'contact_name' then nullif(p_head->>'contact_name','') else contact_name end,
      contact_phone = case when p_head ? 'contact_phone' then nullif(p_head->>'contact_phone','') else contact_phone end,
      note = case when p_head ? 'note' then nullif(p_head->>'note','') else note end, updated_at = now()
    where id = p_id returning * into d;
  end if;
  id_ := d.id;
  if p_lines is not null then
    delete from sales_delivery_lines where delivery_id = id_;
    for x in select value from jsonb_array_elements(p_lines) loop
      if coalesce(nullif(x->>'qty','')::numeric, 0) <= 0 then continue; end if;
      select * into sl from sales_order_lines where id = (x->>'so_line_id')::uuid and order_id = o.id;
      if not found then raise exception 'Dòng không thuộc đơn bán %', o.code; end if;
      rem := sl.qty - sl.delivered_qty - sales_open_delivery_qty(sl.id, id_);
      if (x->>'qty')::numeric > rem then raise exception '"%": còn lại % để giao, không giao được %', sl.description, rem, x->>'qty'; end if;
      if sl.product_id is not null then
        avail := sales_fg_on_hand(sl.product_id, wh) - coalesce((select sum(l.qty) from sales_delivery_lines l join sales_deliveries dd on dd.id = l.delivery_id
                   where l.product_id = sl.product_id and dd.warehouse_id = wh and dd.status <> 'cancelled' and dd.erp_status <> 'posted' and dd.id <> id_), 0);
        if (x->>'qty')::numeric > avail then raise exception '"%": tồn kho thành phẩm còn % (đã trừ phiếu giao khác) — không đủ %', sl.description, greatest(avail, 0), x->>'qty'; end if;
      end if;
      insert into sales_delivery_lines(delivery_id, so_line_id, product_id, project_id, description, qty)
      values (id_, sl.id, sl.product_id, coalesce(sl.project_id, o.project_id), sl.description, (x->>'qty')::numeric);
    end loop;
  end if;
  if not exists (select 1 from sales_delivery_lines where delivery_id = id_) then raise exception 'Phiếu giao chưa có hàng'; end if;
  update sales_deliveries set project_id = coalesce((select project_id from sales_delivery_lines where delivery_id = id_ limit 1), project_id) where id = id_;
  if is_new and o.contract_id is not null then perform sales_terms_trigger(o.contract_id, 'before_delivery'); end if;
  if drv is not null and drv is distinct from auth.uid() then
    perform notify(drv, 'Chuyến giao hàng mới ' || d.code, coalesce((select name from partners where id = o.customer_id), '') || coalesce(' · ' || d.ship_to, ''), '/delivery');
  end if;
  return id_;
end $$;

create or replace function sales_delivery_json(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', d.id, 'code', d.code, 'status', d.status, 'planned_date', d.planned_date, 'vehicle_no', d.vehicle_no,
    'driver_id', d.driver_id, 'driver_name', dr.full_name, 'ship_to', d.ship_to, 'contact_name', d.contact_name, 'contact_phone', d.contact_phone,
    'note', d.note, 'started_at', d.started_at, 'received_by', d.received_by, 'received_at', d.received_at, 'photos', d.photos,
    'driver_note', d.driver_note, 'erp_status', d.erp_status, 'erp_name', d.erp_name, 'erp_error', d.erp_error,
    'customer_name', c.name, 'project_code', p.code, 'sales_order_code', o.code, 'warehouse_name', w.name,
    'lines', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'product_code', pr.code, 'description', l.description, 'qty', l.qty,
              'unit', sl.unit, 'project_code', pj.code) order by sl.seq)
              from sales_delivery_lines l left join sales_order_lines sl on sl.id = l.so_line_id left join products pr on pr.id = l.product_id
              left join projects pj on pj.id = l.project_id where l.delivery_id = d.id), '[]'))
  from sales_deliveries d left join profiles dr on dr.id = d.driver_id left join partners c on c.id = d.customer_id
  left join projects p on p.id = d.project_id left join sales_orders o on o.id = d.sales_order_id left join warehouses w on w.id = d.warehouse_id
  where d.id = p_id;
$$;
revoke all on function sales_delivery_json(uuid) from public, anon, authenticated;

create or replace function sales_delivery_action(p_id uuid, p_action text, p_data jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare d sales_deliveries; office boolean;
begin
  perform sales_guard('sales.delivery','update');
  office := has_perm('sales.delivery','create');
  select * into d from sales_deliveries where id = p_id for update;
  if not found then raise exception 'Không thấy phiếu giao'; end if;
  if not office and d.driver_id is not null and d.driver_id <> auth.uid() then raise exception 'Chuyến này đã giao cho lái xe khác'; end if;
  if p_action = 'start' then
    if d.status <> 'ready' then raise exception 'Chuyến không ở trạng thái chờ xuất phát'; end if;
    update sales_deliveries set status = 'shipping', started_at = now(), driver_id = coalesce(driver_id, auth.uid()),
      vehicle_no = coalesce(nullif(p_data->>'vehicle_no',''), vehicle_no), updated_at = now() where id = p_id;
  elsif p_action = 'confirm' then
    if d.status not in ('ready','shipping') then raise exception 'Chuyến đã xác nhận / đã huỷ'; end if;
    if nullif(btrim(p_data->>'received_by'), '') is null then raise exception 'Nhập tên người nhận hàng'; end if;
    update sales_deliveries set status = 'delivered', received_by = btrim(p_data->>'received_by'),
      received_at = coalesce(nullif(p_data->>'received_at','')::timestamptz, now()),
      photos = coalesce(p_data->'photos', photos), driver_note = nullif(p_data->>'driver_note',''),
      driver_id = coalesce(driver_id, auth.uid()), started_at = coalesce(started_at, now()), confirmed_by = auth.uid(),
      erp_status = 'posting', erp_error = null, updated_at = now() where id = p_id;
    perform erp_enqueue('sales_delivery', p_id);        -- ERPNext Delivery Note (submit, gắn Sales Order) → trừ tồn thành phẩm, mốc T9
  elsif p_action = 'cancel' then
    if not office then raise exception 'Chỉ bộ phận bán hàng / kho huỷ được chuyến'; end if;
    if d.status not in ('ready','shipping') then raise exception 'Chuyến đã giao — không huỷ được'; end if;
    update sales_deliveries set status = 'cancelled', note = concat_ws(' · ', note, nullif(p_data->>'reason','')), updated_at = now() where id = p_id;
  elsif p_action = 'retry_erp' then
    if not office then raise exception 'Chỉ bộ phận bán hàng / kho gửi lại được'; end if;
    if d.status <> 'delivered' or d.erp_status <> 'failed' then raise exception 'Chỉ gửi lại phiếu đã giao mà ERPNext từ chối'; end if;
    update sales_deliveries set erp_status = 'posting', erp_error = null, updated_at = now() where id = p_id;
    perform erp_enqueue('sales_delivery', p_id);
  else raise exception 'Thao tác không hợp lệ: %', p_action;
  end if;
  return sales_delivery_json(p_id);
end $$;

-- Màn hình lái xe: chuyến của tôi (hoặc chưa gán) — không có giá
create or replace function sales_my_deliveries(p_scope text default 'open') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare office boolean;
begin
  perform sales_guard('sales.delivery','view');
  office := has_perm('sales.delivery','create');
  return coalesce((select jsonb_agg(sales_delivery_json(d.id) order by (d.status = 'shipping') desc, d.planned_date, d.code)
    from sales_deliveries d
    where (case when p_scope = 'done' then d.status = 'delivered' and d.received_at > now() - interval '14 days'
                else d.status in ('ready','shipping') end)
      and (office or d.driver_id = auth.uid() or (d.driver_id is null and d.status = 'ready'))), '[]');
end $$;

-- ============ Dự án: dòng thời gian T0–T9 ============
create or replace function project_timeline(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare p projects; prices boolean := sales_can_price();
begin
  if auth.uid() is null or not (has_perm('projects','view') or has_perm('sales','view')) then raise exception 'Không có quyền xem dự án'; end if;
  select * into p from projects where id = p_project;
  if not found then raise exception 'Không thấy dự án'; end if;
  return jsonb_build_object(
    'project', (select to_jsonb(v) - case when prices then '' else 'x' end from projects_v v where v.id = p_project),
    'contract', (select jsonb_build_object('id', c.id, 'code', c.code, 'title', c.title, 'status', c.status, 'signed_date', c.signed_date,
        'delivery_date', c.delivery_date, 'value', case when prices then c.value end, 'owner_name', o.full_name,
        'amendments', (select coalesce(jsonb_agg(jsonb_build_object('code', a.code, 'title', a.title, 'status', a.status, 'approved_at', a.approved_at) order by a.no), '[]')
                         from sales_contract_amendments a where a.contract_id = c.id))
      from sales_contracts c left join profiles o on o.id = c.owner_id where c.id = p.contract_id),
    'lead', (select jsonb_build_object('id', l.id, 'code', l.code, 'source', l.source, 'created_at', l.created_at) from sales_leads l where l.id = p.lead_id),
    'sales_order', (select jsonb_build_object('id', o.id, 'code', o.code, 'status', o.status, 'erp_name', o.erp_name, 'erp_status', o.erp_status, 'erp_error', o.erp_error)
                    from sales_orders o where o.id = p.sales_order_id),
    'steps', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'seq', s.seq, 'name', s.name, 'progress', s.progress, 'plan_end', s.plan_end,
        'actual_start', s.actual_start, 'actual_end', s.actual_end, 'note', s.note, 'source', s.source, 'done_by', u.full_name, 'updated_at', s.updated_at) order by s.seq), '[]')
      from project_steps s left join profiles u on u.id = s.done_by where s.project_id = p_project),
    'events', jsonb_build_object(
      'boms', (select coalesce(jsonb_agg(jsonb_build_object('version', b.version, 'status', b.status, 'approved_at', b.approved_at, 'erp_name', b.erp_name) order by b.created_at desc), '[]')
               from bom b where b.product_id = p.product_id and b.status in ('pending','approved','obsolete')),
      'pos', (select coalesce(jsonb_agg(distinct jsonb_build_object('code', po.code, 'status', po.status, 'expected_date', po.expected_date)), '[]')
              from purchase_orders po join po_lines l on l.po_id = po.id join pr_line_allocations a on a.pr_line_id = l.pr_line_id
              where a.project_id = p_project and po.status <> 'cancelled'),
      'work_orders', (select coalesce(jsonb_agg(jsonb_build_object('code', w.code, 'status', w.status, 'qty', w.qty, 'produced_qty', w.produced_qty, 'erp_name', w.erp_name) order by w.created_at), '[]')
                      from work_orders w where w.project_id = p_project),
      'deliveries', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'code', d.code, 'status', d.status, 'received_at', d.received_at, 'received_by', d.received_by,
                        'erp_name', d.erp_name, 'erp_status', d.erp_status, 'qty', (select sum(qty) from sales_delivery_lines x where x.delivery_id = d.id and x.project_id = p_project)) order by d.created_at), '[]')
                     from sales_deliveries d where exists (select 1 from sales_delivery_lines x where x.delivery_id = d.id and x.project_id = p_project)),
      'material_pct', sales_ms_t7_progress(p_project)));
end $$;

-- Bảng theo dõi nhiều đơn: mã đơn + 10 mốc
create or replace function project_milestones_board(p_include_done boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not (has_perm('projects','view') or has_perm('sales','view')) then raise exception 'Không có quyền xem dự án'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'code', p.code, 'name', p.name, 'status', p.status, 'customer_name', c.name,
      'product_name', pr.name, 'qty', p.qty, 'delivered_qty', p.delivered_qty, 'due_date', p.due_date, 'owner_name', o.full_name,
      'overdue', (p.status not in ('done','cancelled') and p.due_date < sales_today()),
      'contract_code', (select code from sales_contracts where id = p.contract_id),
      'steps', (select coalesce(jsonb_agg(jsonb_build_object('seq', s.seq, 'progress', s.progress, 'actual_end', s.actual_end, 'plan_end', s.plan_end) order by s.seq), '[]')
                from project_steps s where s.project_id = p.id and s.name ~ '^T[0-9]')) order by p.due_date nulls last, p.code)
    from projects p left join partners c on c.id = p.customer_id left join products pr on pr.id = p.product_id left join profiles o on o.id = p.owner_id
    where (p_include_done or p.status not in ('done','cancelled'))
      and exists (select 1 from project_steps s where s.project_id = p.id and s.name ~ '^T[0-9]')), '[]');
end $$;

-- Cập nhật mốc bằng tay (T3 bản vẽ — Kỹ thuật; T4 khách duyệt — Bán hàng; các mốc khác khi cần)
create or replace function project_milestone_set(p_project uuid, p_seq int, p_done boolean, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not (has_perm('projects','update') or has_perm('sales','update') or has_perm('engineering','update')) then
    raise exception 'Không có quyền cập nhật mốc dự án';
  end if;
  if p_seq < 0 or p_seq > 9 then raise exception 'Mốc không hợp lệ'; end if;
  if not exists (select 1 from project_steps where project_id = p_project and name ~ ('^T' || p_seq || '([^0-9]|$)')) then
    raise exception 'Dự án không dùng mẫu mốc T0–T9';
  end if;
  perform sales_ms_set(p_project, p_seq, case when p_done then 100 else 0 end, 'manual', nullif(btrim(p_note), ''), true);
  if p_seq = 3 and p_done then
    update projects set status = 'producing', situation = 'Đã có bản vẽ — chờ khách duyệt (T4)' where id = p_project and status = 'waiting_tech';
    perform notify(owner_id, 'Bản vẽ đã xong (T3) — ' || code, 'Gửi khách duyệt bản vẽ (T4)', '/sales/projects/' || id) from projects where id = p_project and owner_id is not null;
  end if;
  return project_timeline(p_project);
end $$;

-- ============ Quy tắc duyệt: admin chỉnh ============
create or replace function sales_rule_save(p_id uuid, p_row jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare id_ uuid;
begin
  if not is_admin() then raise exception 'Chỉ quản trị sửa quy tắc duyệt'; end if;
  if p_id is null then
    insert into sales_approval_rules(doc_type, kind, threshold, name, approver_role, active, sort)
    values (p_row->>'doc_type', p_row->>'kind', coalesce(nullif(p_row->>'threshold','')::numeric, 0), p_row->>'name',
            coalesce(nullif(p_row->>'approver_role',''), 'admin'), coalesce((p_row->>'active')::boolean, true), coalesce(nullif(p_row->>'sort','')::int, 0))
    returning id into id_;
  else
    update sales_approval_rules set threshold = coalesce(nullif(p_row->>'threshold','')::numeric, threshold), name = coalesce(nullif(p_row->>'name',''), name),
      approver_role = coalesce(nullif(p_row->>'approver_role',''), approver_role), active = coalesce((p_row->>'active')::boolean, active)
    where id = p_id returning id into id_;
  end if;
  return id_;
end $$;

-- ============ Quyền gọi hàm ============
do $$
declare f text;
begin
  foreach f in array array['sales_lead_save(uuid,jsonb)','sales_lead_action(uuid,text,jsonb)','sales_lead_to_customer(uuid)',
    'sales_quote_save(uuid,jsonb,jsonb)','sales_quote_check(uuid)','sales_quote_action(uuid,text,text)',
    'sales_contract_from_quote(uuid)','sales_contract_save(uuid,jsonb,jsonb,jsonb)','sales_contract_action(uuid,text,text)','decide_contract(uuid,boolean)',
    'sales_amendment_save(uuid,uuid,jsonb,jsonb,jsonb)','sales_amendment_action(uuid,text,text)','sales_payment_term_trigger(uuid,date)',
    'sales_deliverable(uuid,uuid)','sales_delivery_save(uuid,jsonb,jsonb)','sales_delivery_action(uuid,text,jsonb)','sales_my_deliveries(text)',
    'project_timeline(uuid)','project_milestones_board(boolean)','project_milestone_set(uuid,int,boolean,text)','sales_rule_save(uuid,jsonb)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array['sales_guard(text,text)','sales_log(uuid,text,text)','sales_notify_approvers(jsonb,text,text,text)',
    'sales_eval_rules(text,jsonb,numeric,numeric)','sales_contract_activate(uuid)','sales_amendment_apply(uuid)','sales_ms_t7_progress(uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;
grant execute on function sales_can_approve(jsonb) to authenticated;
