-- 0100 — Ghi tường minh quyền của admin cho 2 màn hình web mới: Dashboard Ban giám đốc (`ceo_dashboard`)
-- và Cổng khách B2B (`portal`).
-- Admin vốn đã có toàn quyền ngầm (has_perm() và can() ở giao diện), nên file này KHÔNG đổi hành vi;
-- chỉ để 2 module hiện thành dòng trong role_permissions. Chạy lại được.
insert into role_permissions(role_id, module, action, allowed) values
  ('admin','ceo_dashboard','view',true),
  ('admin','portal','view',true), ('admin','portal','create',true),
  ('admin','portal','update',true), ('admin','portal','delete',true)
on conflict do nothing;
