-- 0049 — Giấu giá trị tồn thành phẩm với role không có quyền xem giá (xưởng, thủ kho, QC…)
-- product_ledger: như stock_ledger — authenticated chỉ đọc các cột không có tiền.
revoke select on product_ledger from authenticated;
grant select (id, at, product_id, warehouse_id, qty, project_id, work_order_id, erp_sle, erp_voucher_type, erp_voucher_no)
  on product_ledger to authenticated;

-- product_stock: view chạy quyền chủ (bỏ security_invoker) để tính tổng giá trị, nhưng tự lọc theo quyền
-- và chỉ trả stock_value cho người có quyền xem giá.
drop view if exists product_stock;
create view product_stock as
  select l.product_id, p.code, p.name, l.warehouse_id, w.code as warehouse_code, w.name as warehouse_name,
         sum(l.qty) as on_hand,
         case when has_perm('prices', 'view') then sum(l.value) end as stock_value
    from product_ledger l
    join products p on p.id = l.product_id
    join warehouses w on w.id = l.warehouse_id
   where (has_perm('mfg', 'view') or has_perm('warehouse', 'view') or has_perm('sales', 'view'))
   group by l.product_id, p.code, p.name, l.warehouse_id, w.code, w.name
  having sum(l.qty) <> 0;
revoke all on product_stock from anon, public;
grant select on product_stock to authenticated;
