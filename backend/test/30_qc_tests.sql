-- Kiểm thử QC (migration 20261209000500_qc.sql): mẫu kiểm, phiếu kiểm, NCR, cổng chặn nhập kho thành phẩm, không lộ giá, đã chốt không sửa.
-- Tự kiểm: sai thì RAISE và dừng (ON_ERROR_STOP). ERPNext được GIẢ LẬP bằng cách gọi các hàm bridge_* như worker.
-- Chạy sau 00_supabase_stub.sql + toàn bộ migrations, trên DB test riêng (không chạy trên DB đang dùng).
\set ON_ERROR_STOP 1
set client_min_messages = notice;

insert into auth.users(id, email) values
  ('00000000-0000-0000-0000-0000000000c1','qc-admin@t.vn'), ('00000000-0000-0000-0000-0000000000c2','qc-qc@t.vn'),
  ('00000000-0000-0000-0000-0000000000c3','qc-prod@t.vn'),  ('00000000-0000-0000-0000-0000000000c4','qc-kho@t.vn'),
  ('00000000-0000-0000-0000-0000000000c5','qc-acc@t.vn')
on conflict do nothing;
update profiles set role_id = 'admin' where email = 'qc-admin@t.vn';
update profiles set role_id = 'qc' where email = 'qc-qc@t.vn';
update profiles set role_id = 'production' where email = 'qc-prod@t.vn';
update profiles set role_id = 'warehouse' where email = 'qc-kho@t.vn';
update profiles set role_id = 'accountant' where email = 'qc-acc@t.vn';

-- ---------- dữ liệu nền (postgres) ----------
insert into products(code, name) values ('QC-SP', 'Bình thử QC');
insert into materials(code, name, unit_id, track_lot) select 'QC-PLATE', 'Thép tấm thử QC', id, true from units where code = 'kg';
insert into projects(code, name, product_id, qty) select 'DA-QC-0001', 'Mã đơn thử QC', id, 2 from products where code = 'QC-SP';
insert into bom(product_id, version, is_active, status, erp_name) select id, 'Rev 1', true, 'approved', 'BOM-QC-1' from products where code = 'QC-SP';
insert into work_orders(project_id, product_id, bom_id, qty, status, erp_name)
  select pr.id, p.id, b.id, 2, 'in_process', 'WO-QC-1' from projects pr, products p, bom b where pr.code = 'DA-QC-0001' and p.code = 'QC-SP' and b.erp_name = 'BOM-QC-1';
insert into job_cards(work_order_id, erp_name, seq, operation, workstation_id, workstation, for_qty, completed_qty, status)
  select w.id, 'JC-QC-1', 1, 'Hàn', null, 'Hàn', 2, 2, 'Completed' from work_orders w where w.erp_name = 'WO-QC-1';
insert into job_cards(work_order_id, erp_name, seq, operation, workstation_id, workstation, for_qty, completed_qty, status)
  select w.id, 'JC-QC-2', 2, 'Vệ sinh thử áp', (select id from workstations where code = 'THU-AP'), 'THU-AP', 2, 2, 'Completed' from work_orders w where w.erp_name = 'WO-QC-1';
insert into welds(code, project_id) select 'W-QC-1', id from projects where code = 'DA-QC-0001';
insert into stock_docs(doc_type, status, project_id) select 'receipt', 'posted', id from projects where code = 'DA-QC-0001';
insert into stock_doc_lines(doc_id, material_id, qty, heat_no)
  select d.id, m.id, 100, 'H-QC-1' from stock_docs d, materials m where d.project_id = (select id from projects where code = 'DA-QC-0001') and m.code = 'QC-PLATE';

create temp table t(k text primary key, v text);
grant all on t to authenticated;
insert into t select 'wo', id::text from work_orders where erp_name = 'WO-QC-1';
insert into t select 'jc_weld', id::text from job_cards where erp_name = 'JC-QC-1';
insert into t select 'jc_press', id::text from job_cards where erp_name = 'JC-QC-2';
insert into t select 'weld', id::text from welds where code = 'W-QC-1';
insert into t select 'line', l.id::text from stock_doc_lines l where l.heat_no = 'H-QC-1';
insert into t select 'proj', id::text from projects where code = 'DA-QC-0001';
insert into t select 'tpl_hydro', id::text from qc_templates where code = 'THU-AP-TL';
insert into t select 'tpl_dim', id::text from qc_templates where code = 'KICH-THUOC';
insert into t select 'tpl_vt', id::text from qc_templates where code = 'MOI-HAN-VT';
insert into t select 'tpl_in', id::text from qc_templates where code = 'VT-DAUVAO';
create function pg_temp.v(p text) returns uuid language sql as $$ select v::uuid from t where k = p $$;
create function pg_temp.expect_err(p_sql text, p_like text) returns void language plpgsql as $$
begin
  begin execute p_sql;
  exception when others then
    if sqlerrm not like p_like then raise exception 'Sai thông báo lỗi: "%" (cần giống "%")  SQL: %', sqlerrm, p_like, p_sql; end if;
    return;
  end;
  raise exception 'Lẽ ra phải lỗi "%": %', p_like, p_sql;
end $$;
grant execute on function pg_temp.v(text), pg_temp.expect_err(text, text) to authenticated;

-- Kết quả mẫu cho thử áp thuỷ lực
create function pg_temp.hydro(p_pass boolean) returns jsonb language sql as $$
  select jsonb_build_array(
    jsonb_build_object('seq',1,'value_num',10), jsonb_build_object('seq',2,'value_num',13,'min_value',13),
    jsonb_build_object('seq',3,'value_num',35), jsonb_build_object('seq',4,'value_num', case when p_pass then 0 else 0.3 end),
    jsonb_build_object('seq',5,'value_bool', p_pass), jsonb_build_object('seq',7,'value_text','DH-01'))
$$;
grant execute on function pg_temp.hydro(boolean) to authenticated;

-- ---------- [Q1] Mẫu chuẩn đã seed, cổng chặn mặc định chặn nhập kho ----------
do $$ begin
  if (select count(*) from qc_templates) < 8 then raise exception 'Q1: thiếu mẫu kiểm chuẩn'; end if;
  if (select count(*) from qc_templates where gate) <> 2 then raise exception 'Q1: chỉ thử áp thuỷ lực + thử kín khí được mở cổng'; end if;
  if not exists (select 1 from outbox_entities where entity in ('qc_inspection') ) then raise exception 'Q1: chưa đăng ký entity outbox'; end if;
  raise notice 'Q1 OK: % mẫu kiểm chuẩn, entity outbox đã đăng ký', (select count(*) from qc_templates);
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000c3',false);   -- Sản xuất
select pg_temp.expect_err(format('select wo_complete(%L, 1)', pg_temp.v('wo')), 'Chưa có phiếu kiểm CUỐI CÙNG%');
do $$ begin
  if exists (select 1 from wo_completions) then raise exception 'Q1: cổng chặn không được để lọt dòng nhập kho'; end if;
  raise notice 'Q1 OK: chưa có phiếu kiểm cuối cùng → wo_complete bị chặn';
end $$;

-- ---------- [Q2] Phân quyền lập phiếu: Sản xuất chỉ làm phiếu trong quá trình, không chốt ----------
insert into t select 'in1', (qc_inspection_save(null, jsonb_build_object('template_id', pg_temp.v('tpl_dim'), 'job_card_id', pg_temp.v('jc_weld'), 'qty', 1),
  jsonb_build_array(jsonb_build_object('seq',1,'value_text','BV-01 Rev A'), jsonb_build_object('seq',2,'value_num',1000,'min_value',998,'max_value',1002),
                    jsonb_build_object('seq',3,'value_num',1500,'min_value',1495,'max_value',1505), jsonb_build_object('seq',4,'value_num',10,'min_value',9,'max_value',11),
                    jsonb_build_object('seq',5,'value_num',0.5))))->>'id';
select pg_temp.expect_err(format('select qc_inspection_save(null, %L::jsonb)', jsonb_build_object('template_id', pg_temp.v('tpl_hydro'), 'work_order_id', pg_temp.v('wo'))::text),
  '%chỉ lập phiếu kiểm trong quá trình%');
select pg_temp.expect_err(format('select qc_inspection_save(null, %L::jsonb)', jsonb_build_object('template_id', pg_temp.v('tpl_in'), 'doc_line_id', pg_temp.v('line'))::text),
  '%chỉ lập phiếu kiểm trong quá trình%');
select pg_temp.expect_err(format('select qc_inspection_finalize(%L)', pg_temp.v('in1')), 'Không có quyền QC (approve)');
do $$ begin
  if (select project_id from qc_inspections where id = pg_temp.v('in1')) <> pg_temp.v('proj') then raise exception 'Q2: phiếu không gắn mã đơn'; end if;
  if (select work_order_id from qc_inspections where id = pg_temp.v('in1')) <> pg_temp.v('wo') then raise exception 'Q2: phiếu không suy ra lệnh sản xuất'; end if;
  if (select result from qc_inspections where id = pg_temp.v('in1')) <> 'pass' then raise exception 'Q2: kết quả tự tính phải đạt (có % )', (select result from qc_inspections where id = pg_temp.v('in1')); end if;
  raise notice 'Q2 OK: Sản xuất lập được phiếu trong quá trình (gắn mã đơn + lệnh), không lập phiếu cuối/đầu vào, không chốt';
end $$;
-- Chọn nhiều hơn một đối tượng → lỗi
select pg_temp.expect_err(format('select qc_inspection_save(null, %L::jsonb)', jsonb_build_object('template_id', pg_temp.v('tpl_dim'), 'job_card_id', pg_temp.v('jc_weld'),
  'work_order_id', pg_temp.v('wo'))::text), 'Chọn đúng MỘT đối tượng kiểm%');

-- ---------- [Q3] QC: phiếu cuối cùng không đạt → tự mở NCR + project_issues, cổng vẫn chặn ----------
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000c2',false);   -- QC
insert into t select 'fin1', (qc_inspection_save(null, jsonb_build_object('template_id', pg_temp.v('tpl_hydro'), 'work_order_id', pg_temp.v('wo'), 'qty', 1),
  jsonb_build_array(jsonb_build_object('seq',1,'value_num',10))))->>'id';
select pg_temp.expect_err(format('select qc_inspection_finalize(%L)', pg_temp.v('fin1')), 'Chưa chốt được%');
do $$ begin
  if (select result from qc_inspections where id = pg_temp.v('fin1')) <> 'pending' then raise exception 'Q3: thiếu số liệu thì phải pending'; end if;
end $$;
select qc_inspection_save(pg_temp.v('fin1'), '{}'::jsonb, pg_temp.hydro(false));
select qc_inspection_finalize(pg_temp.v('fin1'));
do $$
declare n qc_ncrs;
begin
  if (select result || '|' || status from qc_inspections where id = pg_temp.v('fin1')) <> 'fail|final' then raise exception 'Q3: phải fail|final'; end if;
  select * into n from qc_ncrs where inspection_id = pg_temp.v('fin1');
  if n.id is null or n.status <> 'open' or n.project_id <> pg_temp.v('proj') or n.work_order_id <> pg_temp.v('wo') then raise exception 'Q3: không tự mở NCR đúng'; end if;
  if n.description not like '%Áp suất sụt%' or n.description not like '%không đạt%' then raise exception 'Q3: mô tả NCR thiếu thông số lỗi: %', n.description; end if;
  if not exists (select 1 from project_issues where id = n.issue_id and kind = 'defect' and severity = 'high' and status = 'open') then raise exception 'Q3: chưa gắn project_issues'; end if;
  perform set_config('t.ncr', n.id::text, false);
  raise notice 'Q3 OK: phiếu thử áp không đạt → NCR % (open) + project_issues, ghi cả thông số lỗi', n.code;
end $$;
select pg_temp.expect_err(format('select wo_complete(%L, 1)', pg_temp.v('wo')), 'Không có quyền%');   -- QC không có mfg:update (không phải việc của QC)

-- ---------- [Q4] NCR: đóng cần nguyên nhân + hướng xử lý + phiếu kiểm lại đạt ----------
select pg_temp.expect_err(format('select qc_ncr_action(%L, ''close'')', current_setting('t.ncr')::uuid), 'Chỉ đóng được NCR đang xử lý%');
select qc_ncr_save(current_setting('t.ncr')::uuid, jsonb_build_object('disposition', 'rework', 'disposition_note', 'Hàn vá + thử lại'));
select pg_temp.expect_err(format('select qc_ncr_action(%L, ''close'')', current_setting('t.ncr')::uuid), 'Cần ghi nguyên nhân%');
select qc_ncr_save(current_setting('t.ncr')::uuid, jsonb_build_object('cause', 'Mối hàn chân bình thiếu ngấu'));
select pg_temp.expect_err(format('select qc_ncr_action(%L, ''close'')', current_setting('t.ncr')::uuid), 'Chưa có phiếu kiểm lại ĐẠT%');
-- phiếu kiểm lại phải cùng đối tượng + của phiếu không đạt
select pg_temp.expect_err(format('select qc_inspection_save(null, %L::jsonb)', jsonb_build_object('template_id', pg_temp.v('tpl_hydro'), 'work_order_id', pg_temp.v('wo'),
  'retest_of_id', pg_temp.v('in1'))::text), 'Chỉ lập phiếu kiểm lại cho phiếu KHÔNG ĐẠT%');
insert into t select 'fin2', (qc_inspection_save(null, jsonb_build_object('template_id', pg_temp.v('tpl_hydro'), 'work_order_id', pg_temp.v('wo'), 'qty', 1,
  'retest_of_id', pg_temp.v('fin1')), pg_temp.hydro(true)))->>'id';
select qc_inspection_finalize(pg_temp.v('fin2'));
select qc_ncr_action(current_setting('t.ncr')::uuid, 'close', 'Đã hàn vá, thử lại đạt');
do $$ begin
  if (select status from qc_ncrs where id = current_setting('t.ncr')::uuid) <> 'closed' then raise exception 'Q4: NCR chưa đóng'; end if;
  if (select i.status from qc_ncrs n join project_issues i on i.id = n.issue_id where n.id = current_setting('t.ncr')::uuid) <> 'resolved' then raise exception 'Q4: project_issues chưa resolved'; end if;
  if qc_gate_passed(pg_temp.v('wo')) <> 1 then raise exception 'Q4: gate_passed phải = 1, đang %', qc_gate_passed(pg_temp.v('wo')); end if;
  raise notice 'Q4 OK: NCR đóng khi có phiếu kiểm lại ĐẠT; project_issues → resolved';
end $$;
-- Nhân nhượng cần người có quyền duyệt (QC có quyền duyệt; Sản xuất thì không)
insert into t select 'ncr2', (qc_ncr_save(null, jsonb_build_object('description', 'Xước nhẹ lớp sơn', 'project_id', pg_temp.v('proj'))))->>'id';
select qc_ncr_save(pg_temp.v('ncr2'), jsonb_build_object('disposition', 'concession', 'cause', 'Va chạm khi cẩu'));
do $$ begin
  if (select status from qc_ncrs where id = pg_temp.v('ncr2')) <> 'pending_approval' then raise exception 'Q4: nhân nhượng phải chờ duyệt'; end if;
end $$;
select pg_temp.expect_err(format('select qc_ncr_action(%L, ''close'')', pg_temp.v('ncr2')), 'Chỉ đóng được NCR đang xử lý%');
select qc_ncr_action(pg_temp.v('ncr2'), 'approve_concession', 'Khách chấp nhận, sơn dặm lại');
select qc_ncr_action(pg_temp.v('ncr2'), 'close', 'Đã sơn dặm');
do $$ begin
  if (select status || '|' || coalesce(concession_by::text, '') from qc_ncrs where id = pg_temp.v('ncr2')) not like 'closed|%-%' then raise exception 'Q4: nhân nhượng chưa ghi người duyệt'; end if;
  raise notice 'Q4 OK: nhân nhượng cần duyệt rồi mới đóng, ghi người duyệt';
end $$;

-- ---------- [Q5] Phiếu đã chốt không sửa được; sai thì lập phiếu thay thế ----------
select pg_temp.expect_err(format('update qc_inspections set qty = 5 where id = %L', pg_temp.v('fin2')), 'permission denied%');
select pg_temp.expect_err(format('delete from qc_inspections where id = %L', pg_temp.v('fin2')), 'permission denied%');
select pg_temp.expect_err(format('select qc_inspection_save(%L, ''{"qty": 1}'')', pg_temp.v('fin2')), 'Phiếu % đã chốt%');
select pg_temp.expect_err(format('select qc_inspection_delete_draft(%L)', pg_temp.v('fin2')), 'Phiếu đã chốt%');
reset role;
-- Kể cả quyền cao (postgres) cũng bị trigger chặn sửa nội dung phiếu / kết quả đã chốt
select pg_temp.expect_err(format('update qc_inspections set qty = 5 where id = %L', pg_temp.v('fin2')), 'Phiếu kiểm % đã chốt, không sửa được%');
select pg_temp.expect_err(format('update qc_inspection_results set value_bool = false where inspection_id = %L and seq = 5', pg_temp.v('fin2')), 'Phiếu kiểm đã chốt%');
select pg_temp.expect_err(format('delete from qc_inspection_results where inspection_id = %L', pg_temp.v('fin2')), 'Phiếu kiểm đã chốt%');
select pg_temp.expect_err(format('delete from qc_inspections where id = %L', pg_temp.v('fin2')), 'Phiếu kiểm % đã chốt, không xoá được%');
select pg_temp.expect_err(format('update qc_inspections set status = ''draft'' where id = %L', pg_temp.v('fin2')), 'Phiếu kiểm % đã chốt%');
do $$ begin raise notice 'Q5 OK: phiếu đã chốt không sửa / xoá / mở lại được (kể cả postgres), chỉ qua phiếu thay thế'; end $$;

-- Thay thế: phiếu cũ bị thay chỉ khi phiếu mới được CHỐT; cổng chỉ tính phiếu chưa bị thay
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000c2',false);
insert into t select 'fin2b', (qc_inspection_replace(pg_temp.v('fin2')))::text;
do $$ begin
  if qc_gate_passed(pg_temp.v('wo')) <> 1 then raise exception 'Q5: phiếu thay thế đang soạn chưa được làm đổi cổng'; end if;
  if (select replaces_id from qc_inspections where id = pg_temp.v('fin2b')) <> pg_temp.v('fin2') then raise exception 'Q5: thiếu replaces_id'; end if;
end $$;
select pg_temp.expect_err(format('select qc_inspection_replace(%L)', pg_temp.v('fin2')), 'Đã có phiếu thay thế đang soạn');
select qc_inspection_save(pg_temp.v('fin2b'), '{}'::jsonb, '[{"seq":5,"value_bool":false}]'::jsonb);   -- phát hiện lại: thực ra có rò
select qc_inspection_finalize(pg_temp.v('fin2b'));
do $$ begin
  if (select superseded_by from qc_inspections where id = pg_temp.v('fin2')) <> pg_temp.v('fin2b') then raise exception 'Q5: phiếu cũ chưa bị thay'; end if;
  if qc_gate_passed(pg_temp.v('wo')) <> 0 then raise exception 'Q5: phiếu đã bị thay vẫn được tính vào cổng'; end if;
  if not exists (select 1 from qc_ncrs where inspection_id = pg_temp.v('fin2b')) then raise exception 'Q5: phiếu thay thế không đạt phải mở NCR'; end if;
  raise notice 'Q5 OK: phiếu thay thế chốt xong → phiếu cũ bị thay, cổng tính lại (0 phiếu đạt), NCR mới';
end $$;
-- khôi phục: kiểm lại đạt để mở cổng
insert into t select 'fin3', (qc_inspection_save(null, jsonb_build_object('template_id', pg_temp.v('tpl_hydro'), 'work_order_id', pg_temp.v('wo'), 'qty', 1,
  'retest_of_id', pg_temp.v('fin2b')), pg_temp.hydro(true)))->>'id';
select qc_inspection_finalize(pg_temp.v('fin3'));

-- ---------- [Q6] Cổng chặn: nhập kho theo số lượng phiếu đạt ----------
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000c3',false);   -- Sản xuất
select wo_complete(pg_temp.v('wo'), 1);
reset role;
update wo_completions set status = 'posted' where work_order_id = pg_temp.v('wo');
update work_orders set produced_qty = 1 where id = pg_temp.v('wo');
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000c3',false);
select pg_temp.expect_err(format('select wo_complete(%L, 1)', pg_temp.v('wo')), 'Chưa có phiếu kiểm CUỐI CÙNG%nhập kho đến 2 sản phẩm%hiện mới đạt 1%');
do $$ begin raise notice 'Q6 OK: 1 phiếu đạt → nhập được 1 sản phẩm; sản phẩm thứ 2 bị chặn đến khi có phiếu đạt thứ 2'; end $$;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000c2',false);
insert into t select 'fin4', (qc_inspection_save(null, jsonb_build_object('template_id', pg_temp.v('tpl_hydro'), 'work_order_id', pg_temp.v('wo'), 'qty', 1), pg_temp.hydro(true)))->>'id';
select qc_inspection_finalize(pg_temp.v('fin4'));
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000c3',false);
select wo_complete(pg_temp.v('wo'), 1);
do $$ begin
  if (select count(*) from wo_completions where work_order_id = pg_temp.v('wo')) <> 2 then raise exception 'Q6: phải có 2 lần nhập kho'; end if;
  raise notice 'Q6 OK: đủ 2 phiếu đạt → nhập đủ 2 sản phẩm';
end $$;

-- ---------- [Q7] QC không thấy giá; kế toán nhập chi phí NCR ----------
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000c5',false);   -- Kế toán
select qc_ncr_set_cost(pg_temp.v('ncr2'), 2500000);
do $$ begin
  if (select cost from qc_ncr_costs where ncr_id = pg_temp.v('ncr2')) <> 2500000 then raise exception 'Q7: kế toán phải thấy / nhập được chi phí'; end if;
  if (qc_dossier(pg_temp.v('proj'))->'ncrs') is null then raise exception 'Q7: dossier'; end if;
  if not exists (select 1 from jsonb_array_elements(qc_dossier(pg_temp.v('proj'))->'ncrs') x where (x->>'cost')::numeric = 2500000) then raise exception 'Q7: kế toán phải thấy chi phí NCR trong hồ sơ'; end if;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000c2',false);   -- QC
select pg_temp.expect_err(format('select qc_ncr_set_cost(%L, 1)', pg_temp.v('ncr2')), 'Không có quyền nhập chi phí NCR');
do $$
declare d jsonb := qc_dossier(pg_temp.v('proj'));
begin
  if (select count(*) from qc_ncr_costs) <> 0 then raise exception 'Q7: QC đọc được bảng chi phí NCR'; end if;
  if (select count(*) from stock_ledger_costs) <> 0 then raise exception 'Q7: QC đọc được giá vốn kho'; end if;
  if exists (select 1 from jsonb_array_elements(d->'ncrs') x where x->>'cost' is not null) then raise exception 'Q7: hồ sơ chất lượng lộ chi phí cho QC'; end if;
  if (select (select count(*) from jsonb_object_keys(x)) from jsonb_array_elements(d->'ncrs') x limit 1) is null then raise exception 'Q7: dossier không có NCR'; end if;
  if (d::text || qc_pending()::text || qc_targets('final')::text || qc_inspection_get(pg_temp.v('fin1'))::text) ~* '(unit_cost|price|stock_value|"value": ?[0-9]+000000)' then
    raise exception 'Q7: có dấu hiệu lộ giá trong RPC QC'; end if;
  if exists (select 1 from qc_ncrs_v where id = pg_temp.v('ncr2') and false) then null; end if;
  raise notice 'Q7 OK: QC không đọc được chi phí NCR / giá vốn, không nhập được chi phí; hồ sơ + RPC không có trường giá';
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000c4',false);   -- Thủ kho: chỉ xem
select pg_temp.expect_err(format('select qc_inspection_save(null, %L::jsonb)', jsonb_build_object('template_id', pg_temp.v('tpl_dim'), 'job_card_id', pg_temp.v('jc_weld'))::text), 'Không có quyền QC (create)');
select pg_temp.expect_err(format('select qc_ncr_action(%L, ''cancel'', ''x'')', pg_temp.v('ncr2')), 'Không có quyền QC (approve)');
do $$ begin
  if (select count(*) from qc_inspections) = 0 then raise exception 'Q7: thủ kho phải xem được phiếu kiểm'; end if;
  if (select count(*) from qc_ncr_costs) <> 0 then raise exception 'Q7: thủ kho không được thấy chi phí NCR'; end if;
  raise notice 'Q7 OK: thủ kho chỉ xem phiếu, không lập/duyệt, không thấy chi phí';
end $$;

-- ---------- [Q8] Mối hàn: kiểm VT không đạt → sổ mối hàn fail; kiểm lại đạt → pass ----------
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000c2',false);
select pg_temp.expect_err(format('select qc_inspection_save(null, %L::jsonb)', jsonb_build_object('template_id', pg_temp.v('tpl_vt'), 'job_card_id', pg_temp.v('jc_weld'))::text),
  'Mẫu kiểm mối hàn (VT) phải gắn vào một mối hàn');
insert into t select 'vt1', (qc_inspection_save(null, jsonb_build_object('template_id', pg_temp.v('tpl_vt'), 'weld_id', pg_temp.v('weld')),
  '[{"seq":1,"value_text":"ISO 5817 B"},{"seq":2,"value_bool":false},{"seq":3,"value_num":2},{"seq":4,"value_bool":true}]'::jsonb))->>'id';
select qc_inspection_finalize(pg_temp.v('vt1'));
do $$ begin
  if (select result || '|' || inspection_method from welds where id = pg_temp.v('weld')) <> 'fail|VT' then raise exception 'Q8: mối hàn phải fail|VT'; end if;
end $$;
select qc_ncr_save((select id from qc_ncrs where inspection_id = pg_temp.v('vt1')), '{"disposition":"rework","cause":"Cháy cạnh","description":"x"}'::jsonb);
do $$ begin
  if (select result from welds where id = pg_temp.v('weld')) <> 'repair' then raise exception 'Q8: sửa lại → mối hàn phải ở trạng thái repair'; end if;
end $$;
insert into t select 'vt2', (qc_inspection_save(null, jsonb_build_object('template_id', pg_temp.v('tpl_vt'), 'weld_id', pg_temp.v('weld'), 'retest_of_id', pg_temp.v('vt1')),
  '[{"seq":1,"value_text":"ISO 5817 B"},{"seq":2,"value_bool":true},{"seq":3,"value_num":2},{"seq":4,"value_bool":true}]'::jsonb))->>'id';
select qc_inspection_finalize(pg_temp.v('vt2'));
do $$ begin
  if (select result from welds where id = pg_temp.v('weld')) <> 'pass' then raise exception 'Q8: kiểm lại đạt → mối hàn pass'; end if;
  raise notice 'Q8 OK: kết quả kiểm mối hàn ghi vào sổ mối hàn (fail → repair → pass)';
end $$;

-- ---------- [Q9] Kiểm vật tư đầu vào + hồ sơ chất lượng theo mã đơn (Heat No.) ----------
do $$
declare p jsonb := qc_pending();
begin
  if not exists (select 1 from jsonb_array_elements(p->'incoming') x where x->>'heat_no' = 'H-QC-1') then raise exception 'Q9: dòng phiếu nhập chưa kiểm phải nằm trong Việc chờ kiểm'; end if;
end $$;
insert into t select 'inc1', (qc_inspection_save(null, jsonb_build_object('template_id', pg_temp.v('tpl_in'), 'doc_line_id', pg_temp.v('line'), 'qty', 100),
  '[{"seq":1,"value_bool":true},{"seq":2,"value_bool":true},{"seq":3,"value_text":"H-QC-1"},{"seq":4,"value_bool":true},{"seq":5,"value_bool":true},{"seq":6,"value_bool":true},{"seq":8,"value_bool":true}]'::jsonb))->>'id';
do $$ begin
  if (select heat_no || '|' || (material_id is not null)::text from qc_inspections where id = pg_temp.v('inc1')) <> 'H-QC-1|true' then raise exception 'Q9: heat/vật tư phải lấy từ dòng phiếu nhập'; end if;
end $$;
select pg_temp.expect_err(format('select qc_inspection_save(null, %L::jsonb)', jsonb_build_object('template_id', pg_temp.v('tpl_in'), 'doc_line_id', pg_temp.v('line'), 'qty', 101)::text), 'Số lượng kiểm%vượt%');
select qc_inspection_finalize(pg_temp.v('inc1'));
reset role;
insert into stock_ledger(source, material_id, warehouse_id, qty, heat_no, project_id, erp_sle)
  select 'transfer', m.id, w.id, -40, 'H-QC-1', pg_temp.v('proj'), 'SLE-QC-1' from materials m, warehouses w where m.code = 'QC-PLATE' and w.code = 'KHO NK';
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000c2',false);
do $$
declare d jsonb := qc_dossier(pg_temp.v('proj')); h jsonb;
begin
  select x into h from jsonb_array_elements(d->'heats') x where x->>'heat_no' = 'H-QC-1';
  if h is null or (h->>'issued_qty')::numeric <> 40 or h->>'incoming_check' not like '%đạt%' then raise exception 'Q9: hồ sơ thiếu Heat No. + kết quả kiểm đầu vào: %', h; end if;
  if jsonb_array_length(d->'inspections') < 5 or jsonb_array_length(d->'welds') <> 1 or jsonb_array_length(d->'ncrs') < 3 or jsonb_array_length(d->'work_orders') <> 1 then
    raise exception 'Q9: hồ sơ chất lượng thiếu phần: %', jsonb_build_object('insp', jsonb_array_length(d->'inspections'), 'ncr', jsonb_array_length(d->'ncrs')); end if;
  if (d->'welds'->0->>'result') <> 'pass' then raise exception 'Q9: mối hàn trong hồ sơ'; end if;
  if not exists (select 1 from jsonb_array_elements(qc_dossier_list()) x where x->>'code' = 'DA-QC-0001') then raise exception 'Q9: danh sách hồ sơ theo mã đơn'; end if;
  raise notice 'Q9 OK: hồ sơ chất lượng theo mã đơn = % phiếu, % NCR, % mối hàn, Heat H-QC-1 kèm kết quả kiểm đầu vào', jsonb_array_length(d->'inspections'), jsonb_array_length(d->'ncrs'), jsonb_array_length(d->'welds');
end $$;

-- ---------- [Q10] Ảnh/file chỉ thêm khi nháp ----------
reset role;
insert into storage.objects(bucket_id, name) values ('qc-files', '00000000-0000-0000-0000-0000000000c2/x/thu-ap.jpg');
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000c2',false);
insert into t select 'draft', (qc_inspection_save(null, jsonb_build_object('template_id', pg_temp.v('tpl_hydro'), 'work_order_id', pg_temp.v('wo'))))->>'id';
select qc_file_add(pg_temp.v('draft'), 'thu-ap.jpg', '00000000-0000-0000-0000-0000000000c2/x/thu-ap.jpg', 1234);
select pg_temp.expect_err(format('select qc_file_add(%L, ''a.jpg'', ''00000000-0000-0000-0000-0000000000c9/x/a.jpg'', 1)', pg_temp.v('draft')), 'Đường dẫn tệp không hợp lệ');
select pg_temp.expect_err(format('select qc_file_add(%L, ''a.jpg'', ''00000000-0000-0000-0000-0000000000c2/x/chua-co.jpg'', 1)', pg_temp.v('draft')), 'Tệp chưa được tải lên');
select pg_temp.expect_err(format('select qc_file_add(%L, ''a.jpg'', ''00000000-0000-0000-0000-0000000000c2/x/thu-ap.jpg'', 1)', pg_temp.v('fin3')), 'Phiếu đã chốt, không thêm được tệp');
select qc_inspection_delete_draft(pg_temp.v('draft'));
do $$ begin raise notice 'Q10 OK: file đính kèm chỉ khi còn nháp; xoá nháp được'; end $$;
reset role;

-- ---------- [Q11] Cầu nối: payload, đồng bộ, lỗi trả về phiếu ----------
do $$
declare jobs jsonb; job jsonb; pl jsonb; e text;
begin
  jobs := bridge_claim(200);
  if not exists (select 1 from jsonb_array_elements(jobs) x where x->>'entity' = 'qc_inspection' and x->>'entity_id' = pg_temp.v('fin3')::text) then
    raise exception 'Q11: phiếu đã chốt chưa vào outbox'; end if;
  if exists (select 1 from jsonb_array_elements(jobs) x where x->>'entity' = 'qc_inspection' and x->>'entity_id' = pg_temp.v('in1')::text) then
    raise exception 'Q11: phiếu nháp / chưa chốt không được vào outbox'; end if;
  pl := bridge_qc_payload('qc_inspection', pg_temp.v('fin3'));
  if pl->>'ref_type' <> 'Job Card' or pl->>'ref_name' <> 'JC-QC-2' or pl->>'item_entity' <> 'product' then raise exception 'Q11: phiếu cuối phải tham chiếu Job Card thử áp: %', pl - 'results'; end if;
  pl := bridge_qc_payload('qc_inspection', pg_temp.v('vt2'));
  if pl->>'ref_type' <> 'Job Card' or pl->>'ref_name' <> 'JC-QC-1' then raise exception 'Q11: mối hàn tham chiếu Job Card công đoạn hàn: %', pl - 'results'; end if;
  pl := bridge_qc_payload('qc_inspection', pg_temp.v('inc1'));
  if pl->>'item_entity' <> 'material' or pl->>'ref_name' is not null then raise exception 'Q11: phiếu nhập chưa ghi sổ thì chưa có ref: %', pl - 'results'; end if;
  if jsonb_array_length(bridge_qc_payload('qc_template', pg_temp.v('tpl_hydro'))->'params') <> 8 then raise exception 'Q11: payload mẫu'; end if;
  -- ERPNext xác nhận
  perform bridge_qc_synced('qc_inspection', pg_temp.v('fin3'), 'MAT-QA-2026-00001', 'Accepted');
  if (select erp_name || '|' || erp_status from qc_inspections where id = pg_temp.v('fin3')) <> 'MAT-QA-2026-00001|Accepted' then raise exception 'Q11: chưa ghi erp_name vào phiếu đã chốt'; end if;
  -- ERPNext từ chối → lỗi hiện trên phiếu
  select value into job from jsonb_array_elements(jobs) where value->>'entity' = 'qc_inspection' and value->>'entity_id' = pg_temp.v('vt2')::text;
  perform bridge_failed((job->>'id')::bigint, 'Không có Job Card tham chiếu');
  select erp_error into e from qc_inspections where id = pg_temp.v('vt2');
  if e <> 'Không có Job Card tham chiếu' then raise exception 'Q11: lỗi chưa trả về phiếu: %', e; end if;
  raise notice 'Q11 OK: payload đúng tham chiếu (Job Card / chứng từ kho), erp_name ghi vào phiếu đã chốt, lỗi ERPNext hiện trên phiếu';
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000c2',false);
select qc_sync_retry(pg_temp.v('vt2'));
select pg_temp.expect_err(format('select bridge_qc_payload(''qc_inspection'', %L)', pg_temp.v('vt2')), '%permission denied%');
reset role;
do $$ begin
  if not exists (select 1 from integration_outbox where entity = 'qc_inspection' and entity_id = pg_temp.v('vt2') and status = 'pending') then raise exception 'Q11: thử lại chưa xếp hàng'; end if;
  raise notice 'Q11 OK: thử lại đồng bộ xếp hàng lại; người dùng web không gọi được hàm bridge_*';
end $$;

\echo '=== 30_qc_tests: TẤT CẢ OK ==='
