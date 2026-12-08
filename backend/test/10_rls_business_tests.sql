-- Kiểm thử phân quyền + nghiệp vụ (chạy sau migrations trên DB local có stub Supabase)
\set ON_ERROR_STOP 0
\pset footer off
set client_min_messages = warning;

-- người dùng thử
insert into auth.users(id, email) values
 ('00000000-0000-0000-0000-00000000000a','admin@t.vn'),
 ('00000000-0000-0000-0000-00000000000e','eng@t.vn'),
 ('00000000-0000-0000-0000-00000000000b','kho@t.vn'),
 ('00000000-0000-0000-0000-000000000005','sales@t.vn'),
 ('00000000-0000-0000-0000-00000000000c','acc@t.vn'),
 ('00000000-0000-0000-0000-00000000000d','mh@t.vn')
on conflict do nothing;
update profiles set role_id='admin'      where email='admin@t.vn';
update profiles set role_id='engineer'   where email='eng@t.vn';
update profiles set role_id='warehouse'  where email='kho@t.vn';
update profiles set role_id='sales'      where email='sales@t.vn';
update profiles set role_id='accountant' where email='acc@t.vn';
update profiles set role_id='purchasing' where email='mh@t.vn';

-- ========== ADMIN tạo dữ liệu nền ==========
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000a',false);
insert into materials(code,name,unit_id,min_stock) select 'VT-00001','Thép tấm 10mm',id,50 from units where code='kg';
insert into partners(code,name,kind,phone,tax_code) values ('DT-0001','Cty Thép A','supplier','0900000000','0101234567');
insert into stock_docs(doc_type,to_warehouse_id,reason) select 'receipt',id,'Nhập đầu kỳ' from warehouses where code='KHO NK';
insert into stock_doc_lines(doc_id,material_id,qty,heat_no)
  select d.id, m.id, 100, 'H-778' from stock_docs d, materials m where d.reason='Nhập đầu kỳ' and m.code='VT-00001';
select post_stock_doc(id) from stock_docs where reason='Nhập đầu kỳ';
\echo '--- [1] Số phiếu nhập tự sinh (PN-YYMM-0001) & tồn sau nhập 100'
select doc_no, status from stock_docs;
select code, warehouse, on_hand, stock_status from v_stock_balances where code='VT-00001';

-- ========== KỸ THUẬT ==========
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000e',false);
\echo '--- [2] Kỹ thuật đọc bảng partners gốc: phải 0 dòng (không có view_sensitive)'
select count(*) as partners_rows from partners;
\echo '--- [3] Kỹ thuật đọc partners_v: thấy tên, SĐT/MST bị ẩn (null)'
select code, name, phone, tax_code, sensitive_visible from partners_v;
\echo '--- [4] Kỹ thuật tạo hợp đồng bán: phải BỊ CHẶN'
insert into sales_contracts(title,customer_id) select 'HĐ thử', id from partners_v limit 1;
\echo '--- [5] Kỹ thuật tạo PR + dòng + gửi duyệt: phải OK'
insert into purchase_requests(title,warehouse_id,need_date,priority) select 'Mua thép bổ sung',id,current_date+7,'urgent' from warehouses limit 1;
insert into pr_lines(pr_id,material_id,qty) select r.id,m.id,30 from purchase_requests r, materials m where r.title='Mua thép bổ sung';
insert into pr_lines(pr_id,free_name,free_unit,qty) select id,'Găng tay hàn','đôi',10 from purchase_requests where title='Mua thép bổ sung';
select submit_pr(id) from purchase_requests where title='Mua thép bổ sung';
select code, status, priority from purchase_requests;
\echo '--- [6] Kỹ thuật tự duyệt PR: phải BỊ CHẶN'
select decide_pr(id,true) from purchase_requests where title='Mua thép bổ sung';
\echo '--- [7] Kỹ thuật tự nâng quyền lên admin: phải BỊ CHẶN'
update profiles set role_id='admin' where id=auth.uid();
select role_id from profiles where id=auth.uid();

-- ========== MUA HÀNG duyệt PR (approver của bước duyệt là role 'purchasing') ==========
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000d',false);
\echo '--- [8] Mua hàng duyệt PR: phải OK -> approved'
select decide_pr(id,true) from purchase_requests where title='Mua thép bổ sung';
select code, status, progress_pct from purchase_requests_v;

-- ========== THỦ KHO ==========
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000b',false);
\echo '--- [9] Thủ kho xuất 500 (chỉ còn 100): ghi sổ phải BÁO LỖI không đủ tồn'
insert into stock_docs(doc_type,from_warehouse_id,reason) select 'issue',id,'Xuất cho xưởng' from warehouses limit 1;
insert into stock_doc_lines(doc_id,material_id,qty) select d.id,m.id,500 from stock_docs d, materials m where d.reason='Xuất cho xưởng';
select post_stock_doc(id) from stock_docs where reason='Xuất cho xưởng';
\echo '--- [10] Sửa còn 40 rồi ghi sổ: OK, tồn còn 60'
update stock_doc_lines set qty=40 where doc_id=(select id from stock_docs where reason='Xuất cho xưởng');
select post_stock_doc(id) from stock_docs where reason='Xuất cho xưởng';
select code, on_hand, stock_status from v_stock_balances where code='VT-00001';
\echo '--- [11] Kiểm kê: sổ 60, đếm thực tế 45 -> chốt -> tồn 45, trạng thái low (min 50)'
insert into stocktakes(warehouse_id,counter_name) select id,'Thủ kho' from warehouses limit 1;
insert into stocktake_lines(stocktake_id,material_id,system_qty,counted_qty)
  select s.id,m.id,60,45 from stocktakes s, materials m limit 1;
select close_stocktake(id) from stocktakes;
select doc_no, status from stocktakes;
select code, on_hand, stock_status from v_stock_balances where code='VT-00001';
\echo '--- [12] Truy xuất theo heat H-778'
select source, qty, heat_no, doc_no from v_trace where material_code='VT-00001' order by at;

-- ========== KINH DOANH ==========
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000005',false);
\echo '--- [13] Kinh doanh thấy SĐT đối tác (có view_sensitive) & tạo hợp đồng: OK'
select code, phone, sensitive_visible from partners_v;
insert into sales_contracts(title,customer_id,valid_to) select 'HĐ kết cấu thép', id, current_date+20 from partners limit 1;
select code, status, expiring_soon from sales_contracts_v;
\echo '--- [14] Kinh doanh xem phiếu kho: phải 0 dòng (không có quyền warehouse)'
select count(*) as stock_docs_visible from stock_docs;

reset role;
\echo '--- [15] Nhật ký kiểm toán đã ghi'
select table_name, op, count(*) from audit_log group by 1,2 order by 1,2;

-- ========== CA BỔ SUNG ==========
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000e',false);
\echo '--- [16] Kỹ thuật sửa dòng PR nháp của mình (xoá dòng): phải OK'
insert into purchase_requests(title,warehouse_id,need_date) select 'PR nháp 2',id,current_date+3 from warehouses limit 1;
insert into pr_lines(pr_id,free_name,qty) select id,'Đá cắt',5 from purchase_requests where title='PR nháp 2';
delete from pr_lines where pr_id=(select id from purchase_requests where title='PR nháp 2');
select count(*) as lines_left from pr_lines where pr_id=(select id from purchase_requests where title='PR nháp 2');
\echo '--- [17] Kỹ thuật xoá dòng của PR đã duyệt: phải KHÔNG xoá được (0 dòng bị xoá)'
delete from pr_lines where pr_id=(select id from purchase_requests where title='Mua thép bổ sung');
select count(*) as approved_lines_still from pr_lines where pr_id=(select id from purchase_requests where title='Mua thép bổ sung');
\echo '--- [18] Thông báo: kế toán nhận "PR chờ duyệt", kỹ thuật nhận "PR đã được duyệt"'
reset role;
select p.email, n.title from notifications n join profiles p on p.id=n.user_id order by n.id;
\echo '--- [19] Tạo nhóm chat qua RPC: người tạo tự là thành viên, đọc được tin'
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-00000000000e',false);
select create_chat_channel('Xưởng', array['00000000-0000-0000-0000-00000000000b']::uuid[]) is not null as created;
insert into chat_messages(channel_id, body) select id,'Chào kho' from chat_channels where name='Xưởng';
select count(*) as msgs_visible from chat_messages;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000005',false);
\echo '--- [20] Kinh doanh (không phải thành viên) không đọc được tin nhắn nhóm Xưởng: 0'
select count(*) as msgs_visible_sales from chat_messages;
reset role;
set role anon;
\echo '--- [21] Người chưa đăng nhập gọi hàm tạo số chứng từ: phải BỊ CHẶN'
select next_doc_no('XX');
\echo '--- [22] Người chưa đăng nhập đọc vật tư / đối tác: 0 dòng'
select (select count(*) from materials) as mats, (select count(*) from partners_v) as partners;
reset role;
