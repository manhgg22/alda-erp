-- Nhúng ERPNext 16 thẳng vào web ALDA (iframe + tự đăng nhập), không mở trang khác.
-- Chỉ Quản trị (admin — luôn có quyền) và Kế toán được mở desk ERPNext đầy đủ, vì hai vai
-- này vốn đã thấy giá/tài chính; các vai còn lại tiếp tục dùng trang ALDA native (ẩn giá).

-- Quyền module 'erp' (view) cho Kế toán. Admin đã luôn true trong has_perm().
delete from role_permissions where role_id = 'accountant' and permission_module(module) = 'erp';
insert into role_permissions(role_id, module, action, allowed) values ('accountant', 'erp', 'view', true);

-- Cổng kiểm tra cho bridge: trả true nếu người dùng hiện tại được phép mở ERPNext nhúng.
-- Bridge gọi RPC này BẰNG token của chính người dùng (PostgREST chạy dưới auth.uid() đó),
-- nên không cần quyền cao; đây là ranh giới bảo mật thật của vé đăng nhập ERPNext.
create or replace function erp_embed_allowed() returns boolean
  language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and has_perm('erp', 'view');
$$;
grant execute on function erp_embed_allowed() to authenticated;
