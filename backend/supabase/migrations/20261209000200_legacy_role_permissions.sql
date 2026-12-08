-- 0045 — Sửa phân quyền các role "legacy" (Thủ kho, Lái xe, Cơ bản và mọi role tự tạo có base_role)
--
-- Lỗi (audit 08/12/2026): has_perm có nhánh riêng cho role ngoài nhóm đã audit
-- (sales/purchasing/accountant/engineer/qc). Nhánh này chỉ so KHỚP TÊN module y hệt, không đổi tên
-- (catalog→materials, stocktake→warehouse.count…) và không lùi về module cha. Hậu quả:
--   * Thủ kho có warehouse:create nhưng RPC kiểm has_perm('warehouse.in','create') → không lập được phiếu nhập/xuất;
--     có catalog:view nhưng RLS vật tư kiểm 'materials.items' → không thấy vật tư.
--   * Cơ bản/Lái xe/Thủ kho thấy nút "Tạo PR" (pr:create) nhưng RLS kiểm 'purchasing' → bị từ chối.
--
-- Sửa: role legacy dùng CÙNG luật với nhóm đã audit (đổi tên module, quyền con thiếu thì lùi về cha,
-- quyền con = false là quyết định), CỘNG thêm kế thừa base_role (Thủ kho → Cơ bản).
-- Nhóm 5 role đã audit giữ nguyên nhánh cũ, không đổi hành vi.
-- Ghi chú an toàn: tạo/sửa báo giá & PO còn bắt buộc prices:view — các role legacy không có quyền này,
-- nên việc pr ≡ purchasing không mở thêm quyền mua hàng cho họ (đã kiểm bằng test).

create or replace function has_perm(p_module text, p_action text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare r text := my_role(); m text; a text; v boolean; chain text[] := '{}'; cur text; rid text;
begin
  if r = 'none' then return false; end if;
  if r = 'admin' then return true; end if;
  m := permission_module(p_module);
  a := case p_action when 'edit' then 'update' else p_action end;

  if r in ('sales','purchasing','accountant','engineer','qc') then
    -- Nhánh đã audit (giữ nguyên): quyền con false là quyết định; chỉ quyền con THIẾU mới lùi về cha.
    loop
      select allowed into v from user_perm_overrides
        where user_id = auth.uid() and permission_module(module) = m
          and (case action when 'edit' then 'update' else action end) = a;
      if found then return v; end if;
      select allowed into v from role_permissions
        where role_id = r and permission_module(module) = m
          and (case action when 'edit' then 'update' else action end) = a;
      if found then return v; end if;
      if position('.' in m) = 0 then return false; end if;
      m := regexp_replace(m, '\.[^.]+$', '');
    end loop;
  end if;

  -- Role legacy / tự tạo: chuỗi kế thừa role → base_role → … (chặn vòng lặp)
  cur := r;
  while cur is not null and not (cur = any(chain)) loop
    chain := array_append(chain, cur);
    select base_role into cur from roles where id = cur and active;
  end loop;

  loop
    -- Ưu tiên: ghi đè theo người dùng; rồi role gần nhất trong chuỗi. Trong cùng một nơi, dòng khớp đúng
    -- tên module được ưu tiên trước dòng chỉ trùng sau khi đổi tên, và "false" thắng "true".
    select allowed into v from user_perm_overrides
      where user_id = auth.uid() and permission_module(module) = m
        and (case action when 'edit' then 'update' else action end) = a
      order by (module = p_module) desc, allowed asc limit 1;
    if found then return v; end if;
    foreach rid in array chain loop
      select allowed into v from role_permissions
        where role_id = rid and permission_module(module) = m
          and (case action when 'edit' then 'update' else action end) = a
        order by (module = p_module) desc, allowed asc limit 1;
      if found then return v; end if;
    end loop;
    if position('.' in m) = 0 then return false; end if;
    m := regexp_replace(m, '\.[^.]+$', '');
  end loop;
end;
$$;
