-- Mở mục "ERPNext" trên web cho các vai trò nghiệp vụ.
-- An toàn vì bridge giờ đăng nhập ERPNext bằng TÀI KHOẢN RIÊNG của từng người, với role ERPNext khớp vai trò web
-- (alda_cim.embed.ROLE_MAP), không còn dùng chung Administrator. Lái xe / Cơ bản / Khách hàng vẫn không mở được.
insert into role_permissions (role_id, module, action, allowed)
select r, 'erp', 'view', true
from unnest(array['engineer', 'qc', 'production', 'warehouse', 'purchasing', 'sales', 'accountant']) as r
on conflict (role_id, module, action) do update set allowed = excluded.allowed;
