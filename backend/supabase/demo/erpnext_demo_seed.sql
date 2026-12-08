-- DỮ LIỆU MẪU cho demo cầu nối ERPNext (phương án C · Hướng 2) — KHÔNG phải migration, KHÔNG đẩy lên DB thật.
-- Dùng lại đơn mẫu DA-2026-0001 / thành phẩm MAU-SP-01 của gobot_seed.sql (chạy gobot_seed trước).
-- Tên NCC / vật tư đều là tên giả có hậu tố "(mẫu)" hoặc mã MAU-*.
--
-- Chạy:  docker exec -i supabase_db_backend psql -U postgres -v ON_ERROR_STOP=1 < backend/supabase/demo/erpnext_demo_seed.sql

begin;

insert into partners (code, name, kind, address) values
  ('MAU-NCC-01', 'Công ty Thép tấm Hải Phòng (mẫu)', 'supplier', 'Hải Phòng'),
  ('MAU-NCC-02', 'Công ty Vật tư hàn Đông Á (mẫu)',  'supplier', 'Hà Nội')
on conflict (code) do nothing;

insert into warehouses (code, name, address, department_id)
select 'KHO XG', 'Kho xưởng gia công', 'Xưởng Nguyên Khê', (select id from departments where name = 'Kho')
where not exists (select 1 from warehouses where code = 'KHO XG');

insert into materials (code, name, spec, category_id, kind, unit_id, main_supplier_id, min_stock, track_lot, tracking)
select v.code, v.name, v.spec, (select id from material_categories where name = v.cat), v.kind,
       (select id from units where code = v.unit), (select id from partners where code = v.ncc), v.min_stock, v.lot, case when v.lot then 'heat' else 'none' end
from (values
  ('MAU-VT-001', 'Thép tấm SA516 Gr70 dày 12 mm',  '1500 × 6000 mm, MTC 3.1', 'Thép tấm',          'material',   'tấm', 'MAU-NCC-01', 4, true),
  ('MAU-VT-002', 'Thép tấm SA516 Gr70 dày 14 mm',  '1500 × 6000 mm, MTC 3.1', 'Thép tấm',          'material',   'tấm', 'MAU-NCC-01', 2, true),
  ('MAU-VT-003', 'Chỏm cầu elip DN2000 dày 14 mm', 'SA516 Gr70, 2:1',         'Khác',              'material',   'cái', 'MAU-NCC-01', 0, false),
  ('MAU-VT-004', 'Mặt bích DN50 PN16',             'A105, hàn cổ',            'Bu lông & phụ kiện', 'material',   'cái', 'MAU-NCC-01', 8, false),
  ('MAU-VT-005', 'Ống thép đúc DN50 SCH40',        'A106 Gr.B',               'Thép hình',          'material',   'm',   'MAU-NCC-01', 6, false),
  ('MAU-VT-006', 'Que hàn E7018 Ø3.2',             'AWS A5.1, sấy 350°C',     'Vật tư hàn',         'consumable', 'kg',  'MAU-NCC-02', 50, true),
  ('MAU-VT-007', 'Sơn chống gỉ epoxy',             'Thùng 20 L',              'Sơn & hoá chất',     'consumable', 'lít', 'MAU-NCC-02', 20, false)
) as v(code, name, spec, cat, kind, unit, ncc, min_stock, lot)
on conflict (code) do nothing;

-- BOM soạn ở repo cho MAU-SP-01 (Bình chứa khí 10.000 L) — bridge sẽ đẩy sang ERPNext dạng NHÁP
-- để kỹ thuật rà lại rồi Submit (khoá Rev). Số lượng chỉ mang tính minh hoạ.
insert into bom (product_id, version, is_active, note)
select id, 'repo-v1', true, 'BOM mẫu soạn ở repo (trước khi chuyển sang ERPNext)' from products where code = 'MAU-SP-01'
on conflict (product_id, version) do nothing;

insert into bom_items (bom_id, material_id, qty)
select b.id, m.id, v.qty
from bom b join products p on p.id = b.product_id and p.code = 'MAU-SP-01' and b.version = 'repo-v1'
join (values ('MAU-VT-001', 4), ('MAU-VT-003', 2), ('MAU-VT-004', 4), ('MAU-VT-005', 3), ('MAU-VT-006', 25), ('MAU-VT-007', 20)) v(code, qty) on true
join materials m on m.code = v.code
where not exists (select 1 from bom_items where bom_id = b.id);

commit;

select 'vật tư mẫu: ' || count(*) from materials where code like 'MAU-VT-%';
