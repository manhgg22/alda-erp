-- Seed dữ liệu bằng chứng xuyên suốt (idempotent) — gắn vào dự án DA-2026 có sẵn.
-- Chạy bằng postgres (bypass RLS); trigger trg_code tự sinh mã.
\set ON_ERROR_STOP on
do $$
declare
  -- dự án
  p1 uuid := '9bbe017b-59fa-40e3-ba4f-999c74ef55d4'; -- DA-0001 An Bình  SP01
  p2 uuid := 'cf3d0045-59c4-4a26-a4a4-cb3a5b737bd2'; -- DA-0002 Sông Cầu SP02
  p3 uuid := '0a9106ec-f7c0-4bf1-948e-de88aefa8b65'; -- DA-0003 Minh Phát SP03
  p4 uuid := '620326b3-87ad-4086-914b-e3fca2297f21'; -- DA-0004 Hồng Hà  SP04
  p5 uuid := 'd086ea84-a02b-4e71-a0c7-5c32382d507d'; -- DA-0005 Tân Tiến SP05 (done)
  -- khách
  c_mp uuid := '53f0d974-ae6b-496d-8e4c-c8b0fbf1e6b3'; -- Minh Phát
  c_hh uuid := 'f17a3b70-0433-4ede-8de7-1d923ff395f7'; -- Hồng Hà
  c_ab uuid := '164f16c3-b844-4ec4-ae6b-246bb7bbcd5f'; -- An Bình
  c_sc uuid := '9967a697-7d6e-4fd9-9867-b180742e99df'; -- Sông Cầu
  c_tt uuid := 'f70eea63-d984-4b81-918f-103db04d94a8'; -- Tân Tiến
  -- sản phẩm
  s1 uuid := 'b73c43b2-8c3d-4468-9832-e6774df6f3bd'; -- SP01 Bình chứa khí 10.000L
  s2 uuid := '86ab8b59-3160-4d5d-9f30-f570b437c4de'; -- SP02 Nồi hơi
  s3 uuid := '80e29c31-8b2d-4d04-bce0-fd0b7122bd63'; -- SP03 Bồn 20.000L
  s4 uuid := '9beb9b06-5fbe-46fb-b8ca-2c0895dd4465'; -- SP04 Bình áp lực 5m³
  s5 uuid := '0c91ad1b-b137-4333-ab59-16dd01277374'; -- SP05 Bình khí nén 2m³
  -- work orders (DA-0004)
  wo1 uuid := '09c6c478-201b-4b26-8572-2bba796bf16a';
  wo2 uuid := 'd9375560-f003-4747-a227-9b8c90196458';
  wo3 uuid := '8d038ce2-db14-4aec-8714-478fc64092a0';
  -- qc templates
  t_vt uuid := '6520d0ad-0505-4b5d-90f6-0cf61c9849b2';
  t_kt uuid := '1caa9866-8891-433d-84ee-d8d5c1c0a12f';
  t_pt uuid := 'a5fa2d7b-8805-4e9a-b391-ed33daa6920a';
  t_ap uuid := '1b11d517-5fb6-44c7-aa4b-a678b229a827';
  t_kin uuid := '2e181fa5-0dbb-4bdd-8939-bf13b38b7e38';
  -- kho
  w_tp uuid := 'f010247e-0f37-422f-ad3d-18e805a59064';
  -- users
  u_sales uuid := 'eabdbc3e-2220-4712-b45b-31d3b85529b6';
  u_qc    uuid := '03a3367c-e5d1-4256-84f6-27a9c8e94105';
  u_eng   uuid := '5b18d272-b4be-4052-85f9-be1861a2e091';
  u_driver uuid := 'fc2570c9-a94a-4b07-b814-64182c071de6';
  u_admin uuid := 'ad1feeab-ac0a-402c-9a88-2921d9353189';
  -- biến tạm
  l1 uuid; l2 uuid; l3 uuid;
  q1 uuid; q2 uuid; ql1 uuid;
  ct1 uuid; ct2 uuid;
  o1 uuid; o2 uuid; o3 uuid; ol1 uuid; ol3 uuid;
  d1 uuid; d2 uuid;
  i1 uuid; i3 uuid; i4 uuid;
begin
  ---------------------------------------------------------------- 1. CRM leads
  if not exists (select 1 from sales_leads) then
    insert into sales_leads(source,customer_id,customer_name,contact_name,phone,title,product_id,qty,estimated_value,owner_id,created_by,status,project_id,won_at,expected_date)
      values('zalo',c_mp,'Công ty CP Thực phẩm Minh Phát (mẫu)','A. Phát','0903111222','Bồn chứa inox 20.000L cho nhà máy thực phẩm',s3,1,715000000,u_sales,u_sales,'won',p3,now()-interval '20 day', current_date+30)
      returning id into l1;
    insert into sales_leads(source,customer_id,customer_name,contact_name,phone,title,product_id,qty,estimated_value,owner_id,created_by,status,project_id,won_at)
      values('contractor',c_hh,'Công ty TNHH Dệt nhuộm Hồng Hà (mẫu)','C. Hà','0912333444','Bình áp lực 5 m³ cấp hơi',s4,1,393250000,u_sales,u_sales,'won',p4,now()-interval '15 day')
      returning id into l2;
    insert into sales_leads(source,customer_id,customer_name,contact_name,phone,title,product_id,qty,estimated_value,owner_id,created_by,status,respond_by)
      values('phone',c_ab,'Công ty TNHH Khí công nghiệp An Bình (mẫu)','A. Bình','0988555666','Báo giá bình chứa khí 10.000L',s1,1,572000000,u_sales,u_sales,'quoting', current_date+3)
      returning id into l3;
    insert into sales_leads(source,customer_id,customer_name,contact_name,phone,title,product_id,qty,estimated_value,owner_id,created_by,status,respond_by)
      values('website',c_sc,'Nhà máy Giấy Sông Cầu (mẫu)','A. Cầu','0977888999','Yêu cầu nồi hơi đốt dầu 6,5 t/h',s2,1,1320000000,u_sales,u_sales,'new', current_date+5);
    insert into sales_leads(source,customer_name,contact_name,phone,title,qty,estimated_value,owner_id,created_by,status,lost_reason,closed_at)
      values('email','Công ty XD Trường Sơn (mẫu)','A. Sơn','0909000111','Bồn chứa nước 10 m³',1,180000000,u_sales,u_sales,'lost','Giá cao hơn đối thủ 8%', now()-interval '5 day');
    insert into sales_leads(source,customer_name,contact_name,phone,title,qty,owner_id,created_by,status,lost_reason,closed_at)
      values('walk_in','Khách lẻ (mẫu)','A. Minh','0901234567','Hỏi giá bình mini',1,u_sales,u_sales,'cancelled','Khách không phản hồi', now()-interval '2 day');
    -- hoạt động chăm sóc
    insert into sales_lead_activities(lead_id,kind,body,at,by_user) values
      (l3,'call','Đã gọi tư vấn, khách xin báo giá chi tiết', now()-interval '1 day', u_sales),
      (l3,'note','Khách so sánh 2 NCC, cần phản hồi trước thứ 6', now(), u_sales);
    raise notice 'CRM leads: seeded';
  end if;

  ---------------------------------------------------------------- 1b. Báo giá
  if not exists (select 1 from sales_quotes) then
    select id into l1 from sales_leads where customer_id=c_mp and status='won' limit 1;
    select id into l3 from sales_leads where customer_id=c_ab and status='quoting' limit 1;
    insert into sales_quotes(lead_id,customer_id,project_id,title,contact_name,valid_until,delivery_days,subtotal,vat_total,total,status,owner_id,created_by,sent_at,won_at)
      values(l1,c_mp,p3,'Báo giá bồn chứa inox 20.000L','A. Phát',current_date+30,60,650000000,65000000,715000000,'won',u_sales,u_sales,now()-interval '25 day',now()-interval '20 day')
      returning id into q1;
    insert into sales_quote_lines(quote_id,seq,product_id,description,specs,unit,qty,unit_price,discount_pct,vat_rate,amount,vat_amount,total)
      values(q1,1,s3,'Bồn chứa inox SUS304 20.000L','DN2400 x 4500, dày 6mm, có chân đỡ','cái',1,650000000,0,10,650000000,65000000,715000000);
    insert into sales_quotes(lead_id,customer_id,title,contact_name,valid_until,delivery_days,subtotal,vat_total,total,status,owner_id,created_by,sent_at)
      values(l3,c_ab,'Báo giá bình chứa khí 10.000L','A. Bình',current_date+20,75,520000000,52000000,572000000,'sent',u_sales,u_sales,now()-interval '2 day')
      returning id into q2;
    insert into sales_quote_lines(quote_id,seq,product_id,description,specs,unit,qty,unit_price,discount_pct,vat_rate,amount,vat_amount,total)
      values(q2,1,s1,'Bình chứa khí 10.000L','SA516 Gr70, 16 bar','cái',1,520000000,0,10,520000000,52000000,572000000);
    raise notice 'Quotes: seeded';
  end if;

  ---------------------------------------------------------------- 1c. Hợp đồng
  if not exists (select 1 from sales_contracts) then
    select id into q1 from sales_quotes where customer_id=c_mp limit 1;
    insert into sales_contracts(title,customer_id,kind,quote_id,project_id,subtotal,vat_total,value,status,signed_date,delivery_date,payment_terms_text,warranty,owner_id,created_by)
      values('HĐ cung cấp bồn chứa inox 20.000L',c_mp,'sale',q1,p3,650000000,65000000,715000000,'draft',current_date-18,current_date+25,'Tạm ứng 30%, 70% trước giao','12 tháng',u_sales,u_sales)
      returning id into ct1;
    insert into sales_contract_lines(contract_id,seq,product_id,description,unit,qty,unit_price,discount_pct,vat_rate,amount,vat_amount,total,project_id)
      values(ct1,1,s3,'Bồn chứa inox SUS304 20.000L','cái',1,650000000,0,10,650000000,65000000,715000000,p3);
    update sales_contracts set status='active', approved_by=u_admin, approved_at=now()-interval '18 day', activated_at=now()-interval '18 day' where id=ct1;
    insert into sales_contracts(title,customer_id,kind,project_id,subtotal,vat_total,value,status,signed_date,delivery_date,payment_terms_text,warranty,owner_id,created_by)
      values('HĐ cung cấp bình áp lực 5 m³',c_hh,'sale',p4,357500000,35750000,393250000,'draft',current_date-14,current_date+45,'Tạm ứng 25%, 75% trước giao','12 tháng',u_sales,u_sales)
      returning id into ct2;
    insert into sales_contract_lines(contract_id,seq,product_id,description,unit,qty,unit_price,discount_pct,vat_rate,amount,vat_amount,total,project_id)
      values(ct2,1,s4,'Bình áp lực 5 m³','cái',1,357500000,0,10,357500000,35750000,393250000,p4);
    update sales_contracts set status='active', approved_by=u_admin, approved_at=now()-interval '14 day', activated_at=now()-interval '14 day' where id=ct2;
    raise notice 'Contracts: seeded';
  end if;

  ---------------------------------------------------------------- 1d. Đơn bán
  if not exists (select 1 from sales_orders) then
    select id into ct1 from sales_contracts where customer_id=c_mp limit 1;
    select id into ct2 from sales_contracts where customer_id=c_hh limit 1;
    insert into sales_orders(contract_id,customer_id,project_id,due_date,status,subtotal,vat_total,total,created_by)
      values(ct1,c_mp,p3,current_date+25,'producing',650000000,65000000,715000000,u_sales) returning id into o1;
    insert into sales_order_lines(order_id,product_id,description,qty,delivered_qty,unit_price,seq,project_id,unit,discount_pct,vat_rate,amount,vat_amount)
      values(o1,s3,'Bồn chứa inox 20.000L',1,0,650000000,1,p3,'cái',0,10,650000000,65000000) returning id into ol1;
    insert into sales_orders(contract_id,customer_id,project_id,due_date,status,subtotal,vat_total,total,created_by)
      values(ct2,c_hh,p4,current_date+45,'producing',357500000,35750000,393250000,u_sales) returning id into o2;
    insert into sales_order_lines(order_id,product_id,description,qty,delivered_qty,unit_price,seq,project_id,unit,discount_pct,vat_rate,amount,vat_amount)
      values(o2,s4,'Bình áp lực 5 m³',1,0,357500000,1,p4,'cái',0,10,357500000,35750000);
    -- đơn đã giao (DA-0005 done) để có bằng chứng giao hàng
    insert into sales_orders(customer_id,project_id,due_date,status,subtotal,vat_total,total,created_by)
      values(c_tt,p5,current_date-1,'delivered',85000000,8500000,93500000,u_sales) returning id into o3;
    insert into sales_order_lines(order_id,product_id,description,qty,delivered_qty,unit_price,seq,project_id,unit,discount_pct,vat_rate,amount,vat_amount)
      values(o3,s5,'Bình khí nén 2 m³',1,1,85000000,1,p5,'cái',0,10,85000000,8500000) returning id into ol3;
    raise notice 'Orders: seeded';
  end if;

  ---------------------------------------------------------------- 8. Phiếu giao (driver)
  if not exists (select 1 from sales_deliveries) then
    select id into o3 from sales_orders where customer_id=c_tt limit 1;
    select id into ol3 from sales_order_lines where order_id=o3 limit 1;
    select id into o1 from sales_orders where customer_id=c_mp limit 1;
    select id into ol1 from sales_order_lines where order_id=o1 limit 1;
    insert into sales_deliveries(sales_order_id,customer_id,project_id,warehouse_id,planned_date,vehicle_no,driver_id,ship_to,contact_name,contact_phone,status,started_at,received_by,received_at,created_by)
      values(o3,c_tt,p5,w_tp,current_date-1,'29C-123.45',u_driver,'KCN Tân Tiến, Hà Nội','A. Tiến','0905777888','delivered',now()-interval '1 day',  'A. Tiến', now()-interval '20 hour', u_sales)
      returning id into d1;
    insert into sales_delivery_lines(delivery_id,so_line_id,product_id,project_id,description,qty) values(d1,ol3,s5,p5,'Bình khí nén 2 m³',1);
    insert into sales_deliveries(sales_order_id,customer_id,project_id,warehouse_id,planned_date,vehicle_no,driver_id,ship_to,contact_name,contact_phone,status,created_by)
      values(o1,c_mp,p3,w_tp,current_date+2,'29C-678.90',u_driver,'Nhà máy Minh Phát, Hưng Yên','A. Phát','0903111222','ready',u_sales)
      returning id into d2;
    insert into sales_delivery_lines(delivery_id,so_line_id,product_id,project_id,description,qty) values(d2,ol1,s3,p3,'Bồn chứa inox 20.000L',1);
    raise notice 'Deliveries: seeded';
  end if;

  ---------------------------------------------------------------- 6. QC inspections + NCR
  if not exists (select 1 from qc_inspections) then
    insert into qc_inspections(template_id,kind,target_type,project_id,work_order_id,qty,status,result,inspector_id,note)
      values(t_kt,'in_process','work_order',p4,wo1,1,'draft','pending',u_qc,'Kiểm kích thước thân bình đạt') returning id into i1;
    insert into qc_inspection_results(inspection_id,seq,name,kind,unit,value_num,passed) values
      (i1,1,'Đường kính ngoài','numeric','mm',1600,true),
      (i1,2,'Chiều dày thành sau gia công','numeric','mm',6.1,true);
    update qc_inspections set status='final',result='pass',finalized_by=u_qc,finalized_at=now()-interval '3 day' where id=i1;
    insert into qc_inspections(template_id,kind,target_type,project_id,work_order_id,qty,status,result,inspector_id,note)
      values(t_pt,'in_process','work_order',p4,wo1,1,'draft','pending',u_qc,'Thẩm thấu mối hàn đáy đạt') returning id into i3;
    update qc_inspections set status='final',result='pass',finalized_by=u_qc,finalized_at=now()-interval '2 day' where id=i3;
    insert into qc_inspections(template_id,kind,target_type,project_id,work_order_id,qty,status,result,inspector_id,note)
      values(t_ap,'final','work_order',p4,wo3,1,'draft','pending',u_qc,'Thử áp thuỷ lực 1.3x áp thiết kế, giữ 30 phút đạt') returning id into i3;
    insert into qc_inspection_results(inspection_id,seq,name,kind,unit,value_num,passed) values
      (i3,1,'Áp suất thử thực tế','numeric','bar',19.5,true),
      (i3,2,'Thời gian giữ áp','numeric','phút',30,true);
    update qc_inspections set status='final',result='pass',finalized_by=u_qc,finalized_at=now()-interval '1 day' where id=i3;
    insert into qc_inspections(template_id,kind,target_type,project_id,work_order_id,qty,status,result,inspector_id,note)
      values(t_kin,'final','work_order',p4,wo3,1,'draft','pending',u_qc,'Phát hiện rò khí nhẹ tại mặt bích — lập NCR') returning id into i4;
    insert into qc_inspection_results(inspection_id,seq,name,kind,unit,value_bool,passed) values
      (i4,1,'Không rò khi quét bọt xà phòng','pass_fail',null,false,false);
    update qc_inspections set status='final',result='fail',finalized_by=u_qc,finalized_at=now()-interval '10 hour' where id=i4;
    -- 1 phiếu nháp (chờ kiểm)
    insert into qc_inspections(template_id,kind,target_type,project_id,work_order_id,qty,status,result,inspector_id,note)
      values(t_kt,'in_process','work_order',p4,wo2,1,'draft','pending',u_qc,'Chờ kiểm kích thước LSX-2612-0002');
    -- NCR từ phiếu fail
    insert into qc_ncrs(project_id,work_order_id,inspection_id,last_inspection_id,title,description,cause,disposition,status,opened_by,assignee_id)
      values(p4,wo3,i4,i4,'Rò khí tại mặt bích khi thử kín','Thử kín khí phát hiện rò bọt tại mặt bích DN200','Lực siết bu lông không đều','rework','open',u_qc,u_eng);
    raise notice 'QC inspections + NCR: seeded';
  end if;

  ---------------------------------------------------------------- 8b. Yêu cầu B2B
  if not exists (select 1 from portal_requests) then
    insert into portal_requests(project_id,partner_id,author_id,kind,subject,status)
      values(p3,c_mp,u_admin,'schedule','Xin xác nhận lịch giao bồn 20.000L','open') returning id into i1;
    insert into portal_request_messages(request_id,author_id,from_customer,body,created_at) values
      (i1,u_admin,true,'Bên em muốn xác nhận ngày giao hàng dự kiến ạ', now()-interval '6 hour');
    insert into portal_requests(project_id,partner_id,author_id,kind,subject,status)
      values(p4,c_hh,u_admin,'quality','Hỏi kết quả thử áp bình 5 m³','answered') returning id into i3;
    insert into portal_request_messages(request_id,author_id,from_customer,body,created_at) values
      (i3,u_admin,true,'Cho em xin kết quả thử áp ạ', now()-interval '2 day'),
      (i3,u_sales,false,'Thử áp thuỷ lực đã đạt, đang hoàn thiện sơn ạ', now()-interval '1 day');
    insert into portal_requests(project_id,partner_id,author_id,kind,subject,status)
      values(p1,c_ab,u_admin,'question','Xin hồ sơ CO/CQ vật tư','closed');
    raise notice 'Portal requests: seeded';
  end if;

  raise notice 'DONE seed_evidence';
end $$;

-- 7b. Đợt thanh toán của hợp đồng → sinh lịch thu theo đợt (fin_sync_contract).
-- Hợp đồng active khoá sửa dòng con → tạm tắt trigger để chèn đợt (chỉ seed demo).
begin;
set local session_replication_role = replica;
do $$
declare ct1 uuid; ct2 uuid;
begin
  select id into ct1 from sales_contracts where code='HD-2612-0001';
  select id into ct2 from sales_contracts where code='HD-2612-0002';
  if ct1 is not null and not exists(select 1 from contract_payment_terms where contract_id=ct1) then
    insert into contract_payment_terms(contract_id,seq,name,percent,amount,trigger_event,trigger_note,due_days) values
     (ct1,1,'Tạm ứng khi ký hợp đồng',30,195000000,'contract_signed','Trong 3 ngày sau ký',3),
     (ct1,2,'Thanh toán trước khi giao',70,455000000,'before_delivery','Trước khi giao hàng',0);
  end if;
  if ct2 is not null and not exists(select 1 from contract_payment_terms where contract_id=ct2) then
    insert into contract_payment_terms(contract_id,seq,name,percent,amount,trigger_event,trigger_note,due_days) values
     (ct2,1,'Tạm ứng khi ký hợp đồng',25,89375000,'contract_signed','Trong 5 ngày sau ký',5),
     (ct2,2,'Thanh toán trước khi giao',75,268125000,'before_delivery','Trước khi giao hàng',0);
  end if;
end $$;
set local session_replication_role = default;
select c.code, fin_sync_contract(c.id) from sales_contracts c where c.status='active';
commit;
