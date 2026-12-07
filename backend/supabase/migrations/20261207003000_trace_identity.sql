create or replace view v_trace with (security_invoker=true) as
select sl.at,sl.source,sl.qty,sl.lot_no,sl.serial_no,sl.heat_no,
  m.id material_id,m.code material_code,m.name material_name,
  w.name warehouse,d.doc_no,d.reason,d.partner_id,d.project_id,sl.id
from stock_ledger sl join materials m on m.id=sl.material_id
join warehouses w on w.id=sl.warehouse_id left join stock_docs d on d.id=sl.doc_id;
