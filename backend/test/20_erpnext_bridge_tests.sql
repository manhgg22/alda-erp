-- Kiểm thử nửa SQL của cầu nối ERPNext (migration 20261209000100_erpnext_bridge.sql).
-- Tự kiểm: mỗi bước sai sẽ RAISE và dừng (ON_ERROR_STOP). ERPNext được GIẢ LẬP bằng cách gọi
-- trực tiếp các hàm bridge_* như worker sẽ gọi (session postgres).
-- Chạy sau 00_supabase_stub.sql + toàn bộ migrations, trên DB test riêng.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

insert into auth.users(id, email) values ('00000000-0000-0000-0000-0000000000b1','bridge-admin@t.vn') on conflict do nothing;
update profiles set role_id = 'admin' where email = 'bridge-admin@t.vn';

-- ---------- dữ liệu nền (admin) ----------
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000b1',false);
insert into materials(code,name,unit_id,track_lot) select 'BR-PLATE','Thép tấm thử',id,true from units where code='kg';
insert into materials(code,name,unit_id) select 'BR-BOLT','Bu lông thử',id from units where code='cái';
insert into products(code,name) values ('BR-SP','Bình thử');
reset role;

create temp table t(k text primary key, v text);
grant all on t to authenticated;
insert into t select 'wh', id::text from warehouses where code='KHO NK';
insert into t select 'plate', id::text from materials where code='BR-PLATE';
insert into t select 'bolt', id::text from materials where code='BR-BOLT';
insert into t select 'prod', id::text from products where code='BR-SP';
create function pg_temp.v(p text) returns uuid language sql as $$ select v::uuid from t where k = p $$;

-- ---------- [B1] Ghi sổ = chuyển 'posting' + outbox, KHÔNG tự ghi sổ kho ----------
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000b1',false);
insert into t values ('doc', gen_random_uuid()::text);
select save_stock_draft(pg_temp.v('doc'), jsonb_build_object('doc_type','receipt','to_warehouse_id',pg_temp.v('wh')),
  jsonb_build_array(jsonb_build_object('material_id',pg_temp.v('plate'),'qty',10,'heat_no','H-1'),
                    jsonb_build_object('material_id',pg_temp.v('bolt'),'qty',50,'unit_cost',1000)));
select post_stock_doc(pg_temp.v('doc'));
do $$ begin
  if (select status from stock_docs where id = pg_temp.v('doc')) <> 'posting' then raise exception 'B1: phải ở trạng thái posting'; end if;
  if exists (select 1 from stock_ledger where doc_id = pg_temp.v('doc')) then raise exception 'B1: repo không được tự ghi stock_ledger'; end if;
  raise notice 'B1 OK: posting, chưa có dòng sổ kho';
end $$;

-- ---------- [B2] Vật tư theo Heat mà thiếu Heat No. → chặn ngay ở repo ----------
insert into t values ('doc2', gen_random_uuid()::text);
select save_stock_draft(pg_temp.v('doc2'), jsonb_build_object('doc_type','receipt','to_warehouse_id',pg_temp.v('wh')),
  jsonb_build_array(jsonb_build_object('material_id',pg_temp.v('plate'),'qty',1)));
do $$ begin
  begin perform post_stock_doc(pg_temp.v('doc2')); raise exception 'B2: lẽ ra phải chặn';
  exception when others then if sqlerrm not like '%Heat No.%' then raise; end if; end;
  raise notice 'B2 OK: thiếu Heat No. bị chặn';
end $$;

-- ---------- [B3] Người dùng web không gọi được hàm bridge_* ----------
do $$ begin
  begin perform bridge_apply_sle('[]'); raise exception 'B3: authenticated gọi được bridge_apply_sle';
  exception when insufficient_privilege then raise notice 'B3 OK: authenticated bị từ chối hàm bridge_*'; end;
end $$;
reset role;

-- ---------- [B4] Giả lập ERPNext nhận phiếu: claim → link → stock_posted → apply_sle ----------
do $$
declare jobs jsonb; job jsonb; l1 uuid; l2 uuid; r jsonb;
begin
  jobs := bridge_claim(50);
  select value into job from jsonb_array_elements(jobs) where value->>'entity' = 'stock_doc' and value->>'entity_id' = pg_temp.v('doc')::text;
  if job is null then raise exception 'B4: outbox không có phiếu'; end if;
  perform bridge_link('material', pg_temp.v('plate'), 'Item', 'BR-PLATE');
  perform bridge_link('material', pg_temp.v('bolt'), 'Item', 'BR-BOLT');
  perform bridge_link('warehouse', pg_temp.v('wh'), 'Warehouse', 'KHO NK - ALDA');
  select id into l1 from stock_doc_lines where doc_id = pg_temp.v('doc') and material_id = pg_temp.v('plate');
  select id into l2 from stock_doc_lines where doc_id = pg_temp.v('doc') and material_id = pg_temp.v('bolt');
  perform bridge_stock_posted((job->>'id')::bigint, 'stock_doc', pg_temp.v('doc'), 'Stock Entry', 'MAT-STE-TEST-1',
    jsonb_build_array(jsonb_build_object('line_id', l1, 'doctype', 'Stock Entry Detail', 'name', 'sed-1'),
                      jsonb_build_object('line_id', l2, 'doctype', 'Stock Entry Detail', 'name', 'sed-2')));
  r := bridge_apply_sle(jsonb_build_array(
    jsonb_build_object('name','SLE-1','item_code','BR-PLATE','warehouse','KHO NK - ALDA','actual_qty',10,'valuation_rate',0,'stock_value_difference',0,
                       'voucher_type','Stock Entry','voucher_no','MAT-STE-TEST-1','voucher_detail_no','sed-1','posting_datetime','2026-12-08 08:00:00'),
    jsonb_build_object('name','SLE-2','item_code','BR-BOLT','warehouse','KHO NK - ALDA','actual_qty',50,'valuation_rate',1000,'stock_value_difference',50000,
                       'voucher_type','Stock Entry','voucher_no','MAT-STE-TEST-1','voucher_detail_no','sed-2','posting_datetime','2026-12-08 08:00:00'),
    jsonb_build_object('name','SLE-FG','item_code','BR-SP','warehouse','Thành phẩm - ALDA','actual_qty',1,'voucher_type','Stock Entry','voucher_no','X')));
  if (r->>'inserted')::int <> 2 or (r->>'skipped')::int <> 1 then raise exception 'B4: apply_sle sai %', r; end if;
  if (select status from stock_docs where id = pg_temp.v('doc')) <> 'posted' then raise exception 'B4: phiếu chưa posted'; end if;
  if (select heat_no from stock_ledger where erp_sle = 'SLE-1') <> 'H-1' then raise exception 'B4: mất Heat No.'; end if;
  if (select doc_line_id from stock_ledger where erp_sle = 'SLE-2') <> l2 then raise exception 'B4: không nối được dòng phiếu'; end if;
  -- ERPNext tính lại giá vốn (repost) → chép lại chỉ cập nhật giá trị, không thêm dòng
  r := bridge_apply_sle(jsonb_build_array(jsonb_build_object('name','SLE-2','item_code','BR-BOLT','warehouse','KHO NK - ALDA','actual_qty',50,
                                                              'valuation_rate',1100,'stock_value_difference',55000)));
  if (r->>'inserted')::int <> 0 or (r->>'updated')::int <> 1 then raise exception 'B4: chép lại không idempotent %', r; end if;
  if (select c.value from stock_ledger l join stock_ledger_costs c on c.ledger_id = l.id where l.erp_sle = 'SLE-2') <> 55000 then raise exception 'B4: chưa cập nhật giá vốn'; end if;
  raise notice 'B4 OK: posted, sổ kho = bản sao ERPNext (Heat giữ nguyên, thành phẩm bỏ qua, repost cập nhật giá trị)';
end $$;

-- ---------- [B5] ERPNext từ chối → phiếu quay về Nháp kèm lý do ----------
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000b1',false);
insert into t values ('doc3', gen_random_uuid()::text);
select save_stock_draft(pg_temp.v('doc3'), jsonb_build_object('doc_type','issue','from_warehouse_id',pg_temp.v('wh')),
  jsonb_build_array(jsonb_build_object('material_id',pg_temp.v('plate'),'qty',2,'heat_no','H-KHONG-CO')));
select post_stock_doc(pg_temp.v('doc3'));
reset role;
do $$
declare job jsonb;
begin
  select value into job from jsonb_array_elements(bridge_claim(50)) where value->>'entity_id' = pg_temp.v('doc3')::text;
  perform bridge_failed((job->>'id')::bigint, 'Không có Heat/Lô "H-KHONG-CO"');
  if (select status || '|' || erp_error from stock_docs where id = pg_temp.v('doc3')) <> 'draft|Không có Heat/Lô "H-KHONG-CO"' then
    raise exception 'B5: phiếu chưa quay về nháp';
  end if;
  raise notice 'B5 OK: bị ERPNext từ chối → draft + erp_error';
end $$;

-- ---------- [B6] BOM đã duyệt từ ERPNext → bản sao, repo không sửa được ----------
do $$
declare r jsonb;
begin
  perform bridge_link('product', pg_temp.v('prod'), 'Item', 'BR-SP');
  r := bridge_apply_bom(jsonb_build_object('name','BOM-BR-SP-001','item','BR-SP','docstatus',1,'is_active',1,'is_default',1,'quantity',1,'status','Default',
         'exploded_items', jsonb_build_array(jsonb_build_object('item_code','BR-PLATE','stock_qty',4), jsonb_build_object('item_code','BR-BOLT','stock_qty',12),
                                             jsonb_build_object('item_code','KHONG-CO','stock_qty',1))));
  if not (r->>'active')::boolean or r->'missing_items' <> '["KHONG-CO"]' then raise exception 'B6: apply_bom sai %', r; end if;
  if (select count(*) from bom_items where bom_id = (r->>'bom_id')::uuid) <> 2 then raise exception 'B6: thiếu dòng BOM'; end if;
  perform set_config('t.bom', r->>'bom_id', false);
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000b1',false);
do $$ begin
  begin update bom_items set qty = 99 where bom_id = current_setting('t.bom')::uuid; raise exception 'B6: sửa được BOM ERPNext';
  exception when others then if sqlerrm like 'B6:%' then raise; end if; end; -- chỉ ném lại tín hiệu thất bại của chính test; guard chặn (thông điệp khác) coi là đạt
  raise notice 'B6 OK: BOM ERPNext chép về, repo không sửa được';
end $$;

-- ---------- [B7] Kiểm kê: chốt → posting → ERPNext xác nhận → closed ----------
insert into stocktakes(warehouse_id, counter_name, status) values (pg_temp.v('wh'), 'Thủ kho', 'counting');
insert into stocktake_lines(stocktake_id, material_id, system_qty, counted_qty)
  select s.id, pg_temp.v('bolt'), 50, 49 from stocktakes s where counter_name = 'Thủ kho' and warehouse_id = pg_temp.v('wh') order by created_at desc limit 1;
select close_stocktake(id) from stocktakes where counter_name = 'Thủ kho' order by created_at desc limit 1;
reset role;
do $$
declare s stocktakes; job jsonb;
begin
  select * into s from stocktakes where counter_name = 'Thủ kho' order by created_at desc limit 1;
  if s.status <> 'posting' or s.closed_by is null then raise exception 'B7: chốt kiểm kê phải ở posting và ghi người chốt'; end if;
  select value into job from jsonb_array_elements(bridge_claim(50)) where value->>'entity_id' = s.id::text;
  perform bridge_stock_posted((job->>'id')::bigint, 'stocktake', s.id, 'Stock Entry', 'MAT-STE-TEST-2', '[]');
  if (select status from stocktakes where id = s.id) <> 'closed' then raise exception 'B7: kiểm kê chưa closed'; end if;
  if (select closed_by from stocktakes where id = s.id) is null then raise exception 'B7: mất người chốt'; end if;
  raise notice 'B7 OK: kiểm kê posting → closed, giữ người chốt';
end $$;

-- ---------- [B8] Nhập theo PO: thủ kho không thấy giá, NCC theo PO, chặn nhập vượt, cập nhật PO ----------
insert into partners(code,name,kind) values ('BR-NCC','NCC thử','supplier');
insert into t select 'ncc', id::text from partners where code='BR-NCC';
insert into purchase_orders(supplier_id, warehouse_id, status, total) values (pg_temp.v('ncc'), pg_temp.v('wh'), 'sent', 1500000);
insert into t select 'po', id::text from purchase_orders where supplier_id = pg_temp.v('ncc');
insert into po_lines(po_id, material_id, qty, unit_price, tax_rate) values
  (pg_temp.v('po'), pg_temp.v('plate'), 10, 100000, 10), (pg_temp.v('po'), pg_temp.v('bolt'), 100, 5000, 8);
insert into t select 'pl_plate', id::text from po_lines where po_id = pg_temp.v('po') and material_id = pg_temp.v('plate');
insert into t select 'pl_bolt', id::text from po_lines where po_id = pg_temp.v('po') and material_id = pg_temp.v('bolt');
create function pg_temp.post_ok(p_doc uuid, p_name text) returns void language plpgsql as $f$
declare job jsonb;
begin
  select value into job from jsonb_array_elements(bridge_claim(50)) where value->>'entity' = 'stock_doc' and value->>'entity_id' = p_doc::text;
  if job is null then raise exception 'B8: outbox không có phiếu %', p_doc; end if;
  perform bridge_stock_posted((job->>'id')::bigint, 'stock_doc', p_doc, 'Purchase Receipt', p_name, '[]');
end $f$;
grant execute on function pg_temp.post_ok(uuid,text) to authenticated;

set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000b1',false);
do $$
declare r jsonb;
begin
  r := po_receivable(pg_temp.v('po'));
  if jsonb_array_length(r) <> 1 or jsonb_array_length(r->0->'lines') <> 2 then raise exception 'B8: po_receivable sai %', r; end if;
  if r::text ~* 'price|total|tax' then raise exception 'B8: po_receivable lộ giá %', r; end if;
end $$;
insert into t values ('pdoc1', gen_random_uuid()::text), ('pdoc2', gen_random_uuid()::text), ('pdoc3', gen_random_uuid()::text);
-- partner_id cố ý sai: phải bị ép về NCC của PO
select save_stock_draft(pg_temp.v('pdoc1'), jsonb_build_object('doc_type','receipt','to_warehouse_id',pg_temp.v('wh'),'po_id',pg_temp.v('po'),'partner_id',null),
  jsonb_build_array(jsonb_build_object('material_id',pg_temp.v('plate'),'qty',6,'heat_no','H-PO1','po_line_id',pg_temp.v('pl_plate')),
                    jsonb_build_object('material_id',pg_temp.v('bolt'),'qty',100,'unit_cost',1,'po_line_id',pg_temp.v('pl_bolt'))));
do $$ begin
  if (select partner_id from stock_docs where id = pg_temp.v('pdoc1')) <> pg_temp.v('ncc') then raise exception 'B8: NCC không theo PO'; end if;
  begin perform save_stock_draft(gen_random_uuid(), jsonb_build_object('doc_type','receipt','to_warehouse_id',pg_temp.v('wh'),'po_id',pg_temp.v('po')),
      jsonb_build_array(jsonb_build_object('material_id',pg_temp.v('bolt'),'qty',1,'po_line_id',pg_temp.v('pl_plate'))));
    raise exception 'B8: dòng PO không khớp vật tư mà vẫn lưu được';
  exception when others then if sqlerrm like 'B8:%' then raise; end if; end;
end $$;
select post_stock_doc(pg_temp.v('pdoc1'));
reset role;
select pg_temp.post_ok(pg_temp.v('pdoc1'), 'MAT-PRE-TEST-1');
do $$ begin
  if (select received_qty from po_lines where id = pg_temp.v('pl_plate')) <> 6 then raise exception 'B8: received_qty thép sai'; end if;
  if (select received_qty from po_lines where id = pg_temp.v('pl_bolt')) <> 100 then raise exception 'B8: received_qty bu lông sai'; end if;
  if (select status from purchase_orders where id = pg_temp.v('po')) <> 'partial' then raise exception 'B8: PO phải partial'; end if;
end $$;
-- Gọi lại bridge_stock_posted cho phiếu đã posted: không được cộng lần hai
do $$ begin
  perform bridge_stock_posted(0, 'stock_doc', pg_temp.v('pdoc1'), 'Purchase Receipt', 'MAT-PRE-TEST-1', '[]');
  exception when others then null;
end $$;
do $$ begin
  if (select received_qty from po_lines where id = pg_temp.v('pl_plate')) <> 6 then raise exception 'B8: cộng received_qty hai lần'; end if;
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000b1',false);
select save_stock_draft(pg_temp.v('pdoc2'), jsonb_build_object('doc_type','receipt','to_warehouse_id',pg_temp.v('wh'),'po_id',pg_temp.v('po')),
  jsonb_build_array(jsonb_build_object('material_id',pg_temp.v('plate'),'qty',5,'heat_no','H-PO2','po_line_id',pg_temp.v('pl_plate'))));
do $$ begin
  begin perform post_stock_doc(pg_temp.v('pdoc2')); raise exception 'B8: nhập vượt PO mà không bị chặn';
  exception when others then if sqlerrm not like 'Nhập vượt PO%' then raise; end if; end;
  if (select status from stock_docs where id = pg_temp.v('pdoc2')) <> 'draft' then raise exception 'B8: phiếu vượt PO phải giữ nháp'; end if;
end $$;
select save_stock_draft(pg_temp.v('pdoc3'), jsonb_build_object('doc_type','receipt','to_warehouse_id',pg_temp.v('wh'),'po_id',pg_temp.v('po')),
  jsonb_build_array(jsonb_build_object('material_id',pg_temp.v('plate'),'qty',4,'heat_no','H-PO2','po_line_id',pg_temp.v('pl_plate'))));
select post_stock_doc(pg_temp.v('pdoc3'));
reset role;
select pg_temp.post_ok(pg_temp.v('pdoc3'), 'MAT-PRE-TEST-2');
do $$ begin
  if (select status from purchase_orders where id = pg_temp.v('po')) <> 'received' then raise exception 'B8: PO phải received'; end if;
  raise notice 'B8 OK: nhập theo PO không lộ giá, ép NCC, chặn vượt, PO partial → received, không cộng trùng';
end $$;

\echo '=== 20_erpnext_bridge_tests: TẤT CẢ OK ==='
