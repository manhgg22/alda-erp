-- DỮ LIỆU MẪU cho demo GoBot — KHÔNG phải migration, KHÔNG đẩy lên DB thật.
-- Chạy lại được nhiều lần (xoá dữ liệu mẫu cũ theo mã rồi tạo lại).
-- Ngày tháng tính tương đối theo "hôm nay" (giờ VN) để demo luôn có đơn trễ / sắp giao.
-- Tên khách hàng là tên giả, có hậu tố "(mẫu)".
--
-- Chạy:  cd gobot && npm run seed:demo
--   (hoặc) docker exec -i supabase_db_backend psql -U postgres -v ON_ERROR_STOP=1 < backend/supabase/demo/gobot_seed.sql

begin;

delete from projects where code in ('DA-2026-0001','DA-2026-0002','DA-2026-0003','DA-2026-0004','DA-2026-0005');
delete from products where code like 'MAU-SP-%';
delete from partners where code like 'MAU-KH-%';

insert into partners (code, name, kind, address) values
  ('MAU-KH-01', 'Công ty TNHH Khí công nghiệp An Bình (mẫu)', 'customer', 'KCN mẫu, Bắc Ninh'),
  ('MAU-KH-02', 'Nhà máy Giấy Sông Cầu (mẫu)',                'customer', 'Thái Nguyên'),
  ('MAU-KH-03', 'Công ty CP Thực phẩm Minh Phát (mẫu)',       'customer', 'Hưng Yên'),
  ('MAU-KH-04', 'Công ty TNHH Dệt nhuộm Hồng Hà (mẫu)',       'customer', 'Nam Định'),
  ('MAU-KH-05', 'Xưởng cơ khí Tân Tiến (mẫu)',                'customer', 'Hà Nội');

insert into products (code, name, spec) values
  ('MAU-SP-01', 'Bình chứa khí 10.000 L',          'Thép SA516 Gr70, áp suất thiết kế 10 bar'),
  ('MAU-SP-02', 'Nồi hơi đốt dầu 6,5 tấn/h',       'Nồi hơi ống lửa, 10 bar'),
  ('MAU-SP-03', 'Bồn chứa 20.000 L',               'Inox 304, bồn đứng'),
  ('MAU-SP-04', 'Bình áp lực 5 m³',                'Thép SA516 Gr70, 8 bar'),
  ('MAU-SP-05', 'Bình khí nén 2 m³',               'Thép SS400, 12 bar');

-- Hàm tạm: tạo dự án + 10 mốc T0–T9 với hạn kế hoạch tương đối theo hôm nay.
--   p_offsets: hạn kế hoạch (plan_end) của T0..T9, tính bằng số ngày so với hôm nay
--   p_cur:     mốc đang làm (các mốc trước đã xong 100%); 10 = đã xong hết
--   p_cur_pct: % của mốc đang làm
create function pg_temp.seed_order(
  p_code text, p_name text, p_customer text, p_product text, p_status text,
  p_situation text, p_offsets int[], p_cur int, p_cur_pct numeric, p_created_ago int)
returns uuid language plpgsql as $$
declare
  v_today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  v_id uuid;
  i int;
begin
  insert into projects (code, name, customer_id, product_id, qty, due_date, kind, status, situation,
                        template_id, created_at)
  values (p_code, p_name,
          (select id from partners where code = p_customer),
          (select id from products where code = p_product),
          1, v_today + p_offsets[10], 'Đơn hàng', p_status, p_situation,
          'a1da0000-0000-4000-8000-000000000010', now() - make_interval(days => p_created_ago))
  returning id into v_id;

  for i in 0..9 loop
    insert into project_steps (project_id, seq, name, weight, plan_start, plan_end,
                               actual_start, actual_end, progress)
    select v_id, t.seq, t.name, t.weight,
           v_today + coalesce(p_offsets[i], p_offsets[1] - 2),   -- bắt đầu = hạn mốc trước
           v_today + p_offsets[i + 1],
           case when i <= p_cur then v_today + coalesce(p_offsets[i], p_offsets[1] - 2) end,
           case when i < p_cur then v_today + p_offsets[i + 1] end,
           case when i < p_cur then 100 when i = p_cur then p_cur_pct else 0 end
      from progress_template_steps t
     where t.template_id = 'a1da0000-0000-4000-8000-000000000010' and t.seq = i;
  end loop;
  return v_id;
end $$;

-- 1) Đơn mẫu chính của demo: bình 10.000 L đang gia công (T8, 60%), còn 12 ngày tới hạn giao.
select pg_temp.seed_order('DA-2026-0001', 'Bình chứa khí 10.000 L — Khí công nghiệp An Bình',
  'MAU-KH-01', 'MAU-SP-01', 'producing',
  'Đã lốc xong 3/4 khoanh thân, đang gá hàn thân với chỏm. Dự kiến thử áp ngày ' ||
    to_char((now() at time zone 'Asia/Ho_Chi_Minh')::date + 7, 'DD/MM') || '.',
  array[-45,-40,-35,-28,-24,-20,-17,-10,5,12], 8, 60, 45);

-- 2) Nồi hơi 6,5 t/h: kẹt ở T6 đặt mua vật tư, trễ 3 ngày (thiếu van an toàn).
select pg_temp.seed_order('DA-2026-0002', 'Nồi hơi đốt dầu 6,5 tấn/h — Giấy Sông Cầu',
  'MAU-KH-02', 'MAU-SP-02', 'blocked',
  'Chờ NCC báo giá lại van an toàn DN50 và ống lò; chị Yến đang hỏi thêm 2 NCC.',
  array[-30,-26,-21,-15,-12,-8,-3,5,25,35], 6, 50, 30);

-- 3) Bồn 20.000 L: đang thử áp (T9, 70%) nhưng đã quá hạn giao 2 ngày.
select pg_temp.seed_order('DA-2026-0003', 'Bồn chứa inox 20.000 L — Thực phẩm Minh Phát',
  'MAU-KH-03', 'MAU-SP-03', 'producing',
  'Thử áp lần 1 rò mối hàn đáy, đã hàn lại; thử áp lần 2 sáng mai.',
  array[-70,-65,-60,-52,-48,-44,-40,-30,-10,-2], 9, 70, 70);

-- 4) Bình 5 m³: đơn mới hôm qua, đang báo giá (T1).
select pg_temp.seed_order('DA-2026-0004', 'Bình áp lực 5 m³ — Dệt nhuộm Hồng Hà',
  'MAU-KH-04', 'MAU-SP-04', 'planning',
  'Kỹ thuật đã bóc khối lượng, sale đang nhân đơn giá.',
  array[-1,2,6,14,18,22,26,35,50,60], 1, 30, 1);

-- 5) Bình khí nén 2 m³: vừa giao xong hôm qua.
select pg_temp.seed_order('DA-2026-0005', 'Bình khí nén 2 m³ — Cơ khí Tân Tiến',
  'MAU-KH-05', 'MAU-SP-05', 'done',
  'Đã giao và nghiệm thu.',
  array[-60,-55,-50,-44,-40,-36,-33,-25,-8,-1], 10, 0, 60);
update projects set delivered_qty = qty where code = 'DA-2026-0005';

-- Phát sinh đang mở
insert into project_issues (project_id, title, kind, severity, status)
select id, 'NCC báo trễ van an toàn DN50 (dự kiến +5 ngày)', 'delay', 'high', 'open'
  from projects where code = 'DA-2026-0002';
insert into project_issues (project_id, title, kind, severity, status)
select id, 'Rò mối hàn đáy khi thử áp lần 1 — đã hàn lại', 'defect', 'medium', 'in_progress'
  from projects where code = 'DA-2026-0003';

commit;

select code, name, status, due_date from projects where code like 'DA-2026-%' order by code;
