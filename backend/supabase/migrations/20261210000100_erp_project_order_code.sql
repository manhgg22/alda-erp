-- ERPNext là hệ chính (app alda_cim): Project trong ERPNext được đặt tên đúng mã đơn DA-YYYY-NNNN.
-- Patch alda_cim.patches.v1.rename_projects_to_order_code đã đổi PROJ-#### → DA-YYYY-NNNN,
-- nên cập nhật ánh xạ erp_links tương ứng (bridge tìm theo custom_supabase_id nên không phụ thuộc tên).
update erp_links l
   set erp_name = p.code, synced_at = now()
  from projects p
 where l.entity = 'project'
   and l.entity_id = p.id
   and l.erp_name like 'PROJ-%'
   and p.code ~ '^DA-[0-9]{4}-[0-9]{4}$';
