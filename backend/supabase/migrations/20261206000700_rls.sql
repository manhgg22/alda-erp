-- 0007 — Bật RLS cho MỌI bảng và gắn policy theo has_perm(module, action)

-- Helper: 4 policy chuẩn (xem/thêm/sửa/xoá) cho một bảng theo module
create or replace function _std_policies(p_table text, p_module text) returns void
language plpgsql as $$
begin
  execute format('alter table %I enable row level security', p_table);
  execute format('drop policy if exists %I on %I', p_table||'_sel', p_table);
  execute format('drop policy if exists %I on %I', p_table||'_ins', p_table);
  execute format('drop policy if exists %I on %I', p_table||'_upd', p_table);
  execute format('drop policy if exists %I on %I', p_table||'_del', p_table);
  execute format('create policy %I on %I for select using (has_perm(%L,''view''))', p_table||'_sel', p_table, p_module);
  execute format('create policy %I on %I for insert with check (has_perm(%L,''create''))', p_table||'_ins', p_table, p_module);
  execute format('create policy %I on %I for update using (has_perm(%L,''edit'')) with check (has_perm(%L,''edit''))', p_table||'_upd', p_table, p_module, p_module);
  execute format('create policy %I on %I for delete using (has_perm(%L,''delete''))', p_table||'_del', p_table, p_module);
end $$;

-- Tổ chức & kho
select _std_policies('factories','warehouse_settings');
select _std_policies('departments','warehouse_settings');
select _std_policies('warehouses','warehouse_settings');
select _std_policies('bin_locations','warehouse_settings');
-- danh mục kho/đơn vị cần đọc được ở nhiều nơi: cho mọi người đã đăng nhập xem
drop policy if exists warehouses_sel on warehouses;
create policy warehouses_sel on warehouses for select using (auth.uid() is not null);
drop policy if exists departments_sel on departments;
create policy departments_sel on departments for select using (auth.uid() is not null);

-- Danh mục
select _std_policies('units','catalog');
select _std_policies('material_categories','catalog');
select _std_policies('materials','catalog');
select _std_policies('product_types','catalog');
select _std_policies('products','catalog');
select _std_policies('bom','catalog');
select _std_policies('bom_templates','catalog');
select _std_policies('bom_items','catalog');
select _std_policies('cost_factors','catalog');
select _std_policies('employees','hr');
-- vật tư & đơn vị: mọi người đăng nhập được xem (để chọn trong PR, phiếu kho...)
drop policy if exists materials_sel on materials;
create policy materials_sel on materials for select using (auth.uid() is not null);
drop policy if exists units_sel on units;
create policy units_sel on units for select using (auth.uid() is not null);

-- Đối tác: bảng gốc chỉ cho người có view_sensitive đọc; người khác đọc qua partners_v
select _std_policies('partners','catalog');
drop policy if exists partners_sel on partners;
create policy partners_sel on partners for select using (has_perm('catalog','view_sensitive'));
drop policy if exists partners_ins on partners;
create policy partners_ins on partners for insert
  with check (has_perm('catalog','create') or has_perm('sales','create') or has_perm('purchasing','create'));

-- Kho
select _std_policies('stock_docs','warehouse');
select _std_policies('stock_doc_lines','warehouse');
select _std_policies('stocktakes','stocktake');
select _std_policies('stocktake_lines','stocktake');
alter table stock_ledger enable row level security;
drop policy if exists stock_ledger_sel on stock_ledger;
create policy stock_ledger_sel on stock_ledger for select
  using (has_perm('warehouse','view') or has_perm('stock','view') or has_perm('trace','view'));
-- ghi sổ chỉ qua hàm post_stock_doc / close_stocktake (security definer): không có policy insert

-- Bán hàng
select _std_policies('sales_contracts','sales');
select _std_policies('sales_orders','sales');
select _std_policies('sales_order_lines','sales');

-- Mua hàng: PR là module riêng 'pr' (nhiều bộ phận được tạo PR); người tạo luôn xem/sửa PR nháp của mình
select _std_policies('purchase_requests','pr');
drop policy if exists purchase_requests_sel on purchase_requests;
create policy purchase_requests_sel on purchase_requests for select
  using (has_perm('pr','view') or requested_by = auth.uid());
drop policy if exists purchase_requests_upd on purchase_requests;
create policy purchase_requests_upd on purchase_requests for update
  using (has_perm('pr','edit') or (requested_by = auth.uid() and status in ('draft','rejected')))
  with check (has_perm('pr','edit') or requested_by = auth.uid());
select _std_policies('pr_lines','pr');
drop policy if exists pr_lines_sel on pr_lines;
create policy pr_lines_sel on pr_lines for select using (
  has_perm('pr','view') or exists(select 1 from purchase_requests r where r.id = pr_id and r.requested_by = auth.uid()));
drop policy if exists pr_lines_ins on pr_lines;
create policy pr_lines_ins on pr_lines for insert with check (
  has_perm('pr','create') and exists(select 1 from purchase_requests r where r.id = pr_id and (r.requested_by = auth.uid() or has_perm('pr','edit'))));
-- người tạo được sửa/xoá dòng khi PR còn nháp/bị từ chối
drop policy if exists pr_lines_upd on pr_lines;
create policy pr_lines_upd on pr_lines for update using (
  has_perm('pr','edit') or exists(select 1 from purchase_requests r where r.id = pr_id and r.requested_by = auth.uid() and r.status in ('draft','rejected')));
drop policy if exists pr_lines_del on pr_lines;
create policy pr_lines_del on pr_lines for delete using (
  has_perm('pr','delete') or exists(select 1 from purchase_requests r where r.id = pr_id and r.requested_by = auth.uid() and r.status in ('draft','rejected')));
select _std_policies('pr_line_allocations','pr');
drop policy if exists pr_line_allocations_sel on pr_line_allocations;
create policy pr_line_allocations_sel on pr_line_allocations for select using (
  has_perm('pr','view') or exists(select 1 from pr_lines l join purchase_requests r on r.id = l.pr_id where l.id = pr_line_id and r.requested_by = auth.uid()));
select _std_policies('quotations','purchasing');
select _std_policies('quotation_lines','purchasing');
select _std_policies('purchase_orders','purchasing');
select _std_policies('po_lines','purchasing');

-- Sản xuất
select _std_policies('progress_templates','production');
select _std_policies('progress_template_steps','production');
select _std_policies('projects','production');
select _std_policies('project_steps','production');
select _std_policies('project_checks','production');
select _std_policies('production_outputs','production');
select _std_policies('project_issues','production');
select _std_policies('cutting_jobs','cutting');
select _std_policies('cutting_pieces','cutting');
select _std_policies('welders','welding');
select _std_policies('wps','welding');
select _std_policies('welds','welding');

-- Việc của tôi: thấy việc mình được giao hoặc mình tạo
alter table tasks enable row level security;
drop policy if exists tasks_rw on tasks;
create policy tasks_rw on tasks for all
  using (assignee_id = auth.uid() or created_by = auth.uid() or is_admin())
  with check (created_by = auth.uid() or assignee_id = auth.uid() or is_admin());

alter table notifications enable row level security;
drop policy if exists notif_own on notifications;
create policy notif_own on notifications for select using (user_id = auth.uid());
drop policy if exists notif_read on notifications;
create policy notif_read on notifications for update using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Chat
alter table chat_channels enable row level security;
alter table chat_members enable row level security;
alter table chat_messages enable row level security;
drop policy if exists ch_sel on chat_channels;
create policy ch_sel on chat_channels for select using (is_chat_member(id) or is_admin());
drop policy if exists ch_ins on chat_channels;
create policy ch_ins on chat_channels for insert with check (has_perm('chat','create'));
drop policy if exists cm_sel on chat_members;
create policy cm_sel on chat_members for select using (is_chat_member(channel_id) or is_admin());
drop policy if exists cm_ins on chat_members;
create policy cm_ins on chat_members for insert with check (
  exists(select 1 from chat_channels c where c.id = channel_id and c.created_by = auth.uid()) or is_admin());
drop policy if exists msg_sel on chat_messages;
create policy msg_sel on chat_messages for select using (is_chat_member(channel_id));
drop policy if exists msg_ins on chat_messages;
create policy msg_ins on chat_messages for insert with check (is_chat_member(channel_id) and user_id = auth.uid());

-- Nội bộ
select _std_policies('announcements','comms');
select _std_policies('polls','comms');
select _std_policies('poll_options','comms');
select _std_policies('rewards','rewards');
alter table poll_votes enable row level security;
drop policy if exists pv_sel on poll_votes;
create policy pv_sel on poll_votes for select using (has_perm('comms','view'));
drop policy if exists pv_ins on poll_votes;
create policy pv_ins on poll_votes for insert with check (user_id = auth.uid() and has_perm('comms','view'));
drop policy if exists pv_del on poll_votes;
create policy pv_del on poll_votes for delete using (user_id = auth.uid());

-- BI
select _std_policies('bi_questions','bi');
select _std_policies('bi_dashboards','bi');
select _std_policies('bi_dashboard_cards','bi');

-- Quản trị
alter table profiles enable row level security;
drop policy if exists profiles_sel on profiles;
create policy profiles_sel on profiles for select using (auth.uid() is not null);  -- tên người dùng hiển thị khắp nơi
drop policy if exists profiles_self on profiles;
-- Dùng my_role() (SECURITY DEFINER) thay cho subquery tự tham chiếu profiles:
-- Postgres cấm policy chứa subquery trỏ về chính bảng đó (gây "infinite recursion in policy").
create policy profiles_self on profiles for update using (id = auth.uid())
  with check (id = auth.uid() and role_id = my_role()); -- không tự nâng quyền
drop policy if exists profiles_admin on profiles;
create policy profiles_admin on profiles for all using (is_admin()) with check (is_admin());

alter table roles enable row level security;
alter table role_permissions enable row level security;
alter table user_perm_overrides enable row level security;
alter table settings enable row level security;
alter table audit_log enable row level security;
alter table doc_sequences enable row level security;
drop policy if exists roles_sel on roles;            create policy roles_sel on roles for select using (auth.uid() is not null);
drop policy if exists roles_adm on roles;            create policy roles_adm on roles for all using (is_admin()) with check (is_admin());
drop policy if exists rp_sel on role_permissions;    create policy rp_sel on role_permissions for select using (auth.uid() is not null);
drop policy if exists rp_adm on role_permissions;    create policy rp_adm on role_permissions for all using (is_admin()) with check (is_admin());
drop policy if exists upo_adm on user_perm_overrides; create policy upo_adm on user_perm_overrides for all using (is_admin()) with check (is_admin());
drop policy if exists settings_adm on settings;      create policy settings_adm on settings for all using (is_admin()) with check (is_admin());
drop policy if exists audit_sel on audit_log;        create policy audit_sel on audit_log for select using (has_perm('audit','view'));
-- doc_sequences: chỉ hàm next_doc_no (security definer) ghi — không mở policy

-- Nhật ký kiểm toán cho các bảng nghiệp vụ chính
do $$ declare t text;
begin
  foreach t in array array['materials','products','bom','partners','employees','stock_docs','stocktakes',
    'sales_contracts','sales_orders','purchase_requests','quotations','purchase_orders','projects',
    'project_issues','cutting_jobs','welds','profiles','role_permissions','user_perm_overrides'] loop
    execute format('drop trigger if exists trg_audit on %I', t);
    execute format('create trigger trg_audit after insert or update or delete on %I for each row execute function audit_trigger()', t);
  end loop;
end $$;

-- Bảng không có cột id (role_permissions, user_perm_overrides): audit_trigger ghi row_id = null.

-- Người chưa đăng nhập (anon) không được gọi hàm nghiệp vụ
revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;
