-- Kiểm thử HẠNG MỤC 8 (Cổng B2B) + HẠNG MỤC 9 (Dashboard CEO): cách ly dữ liệu giữa các khách.
-- Tự kiểm: sai bước nào sẽ RAISE và dừng (ON_ERROR_STOP). Chạy sau 00_supabase_stub.sql + toàn bộ migrations, trên DB test riêng.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

-- ---------- dữ liệu nền (chạy bằng postgres) ----------
insert into auth.users(id, email) values
  ('00000000-0000-0000-0000-0000000060a1','p-admin@t.vn'),
  ('00000000-0000-0000-0000-0000000060a2','p-sales@t.vn'),
  ('00000000-0000-0000-0000-0000000060a3','p-base@t.vn') on conflict do nothing;
update profiles set role_id = 'admin' where email = 'p-admin@t.vn';
update profiles set role_id = 'sales' where email = 'p-sales@t.vn';
update profiles set role_id = 'base'  where email = 'p-base@t.vn';

create temp table t(k text primary key, v text);
grant all on t to authenticated;
create function pg_temp.v(p text) returns uuid language sql as $$ select v::uuid from t where k = p $$;

insert into partners(code, name, kind) values ('MAU-PT-A','Khách mẫu A','customer'), ('MAU-PT-B','Khách mẫu B','customer'), ('MAU-PT-N','Nhà cung cấp mẫu','supplier');
insert into t select 'ptA', id::text from partners where code = 'MAU-PT-A';
insert into t select 'ptB', id::text from partners where code = 'MAU-PT-B';
insert into t select 'ptN', id::text from partners where code = 'MAU-PT-N';
insert into projects(name, customer_id, status, due_date, situation, owner_id)
  select 'Đơn mẫu của A', id, 'producing', current_date + 30, 'NOI-BO-SECRET-A', '00000000-0000-0000-0000-0000000060a2' from partners where code = 'MAU-PT-A';
insert into projects(name, customer_id, status, due_date, situation)
  select 'Đơn mẫu của B', id, 'producing', current_date + 30, 'NOI-BO-SECRET-B' from partners where code = 'MAU-PT-B';
insert into t select 'prA', id::text from projects where name = 'Đơn mẫu của A';
insert into t select 'prB', id::text from projects where name = 'Đơn mẫu của B';
insert into t select 'codeA', code from projects where name = 'Đơn mẫu của A';
insert into t select 'codeB', code from projects where name = 'Đơn mẫu của B';
insert into project_steps(project_id, seq, name, weight, plan_start, plan_end, progress)
  select pg_temp.v(p), s, 'T' || s || ' · mốc ' || s, 1, current_date, current_date + 5, case when s < 3 then 100 else 0 end
    from (values ('prA'),('prB')) x(p), generate_series(0, 9) s;
update project_steps set name = 'T4 · Khách duyệt bản vẽ' where seq = 4;

-- ---------- [P1] Quản trị/Kinh doanh mời tài khoản khách; người ngoài quyền bị chặn ----------
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000060a3',false);   -- role base
do $$ begin
  begin perform portal_invite_customer(pg_temp.v('ptA'), 'x@kh-a.vn', 'X', 'Matkhau-12345'); raise exception 'P1: base mời được khách';
  exception when others then if sqlerrm ~ '^P[0-9]' or sqlerrm not like '%quyền%' then raise; end if; end;
  raise notice 'P1a OK: role không có quyền portal bị chặn mời tài khoản';
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000060a2',false);   -- sales
do $$
declare r jsonb;
begin
  r := portal_invite_customer(pg_temp.v('ptA'), 'Nguoi1@kh-a.vn', 'Người dùng A1', 'Matkhau-12345');
  insert into t values ('uA1', r->>'user_id');
  r := portal_invite_customer(pg_temp.v('ptA'), 'nguoi2@kh-a.vn', 'Người dùng A2', null);
  insert into t values ('uA2', r->>'user_id');
  if r->>'temp_password' is null then raise exception 'P1: phải trả mật khẩu tạm khi không nhập'; end if;
  r := portal_invite_customer(pg_temp.v('ptB'), 'nguoi1@kh-b.vn', 'Người dùng B1', 'Matkhau-12345');
  insert into t values ('uB1', r->>'user_id');
  begin perform portal_invite_customer(pg_temp.v('ptN'), 'ncc@x.vn', 'NCC', null); raise exception 'P1: gắn tài khoản khách vào nhà cung cấp';
  exception when others then if sqlerrm ~ '^P[0-9]' or sqlerrm not like '%không phải khách hàng%' then raise; end if; end;
  begin perform portal_invite_customer(pg_temp.v('ptB'), 'nguoi1@kh-a.vn', 'Trùng', null); raise exception 'P1: một email gắn 2 khách';
  exception when others then if sqlerrm ~ '^P[0-9]' or sqlerrm not like '%khách hàng khác%' then raise; end if; end;
  begin perform portal_invite_customer(pg_temp.v('ptA'), 'p-base@t.vn', 'Nội bộ', null); raise exception 'P1: biến tài khoản nội bộ thành khách';
  exception when others then if sqlerrm ~ '^P[0-9]' or sqlerrm not like '%nội bộ%' then raise; end if; end;
  if (select count(*) from portal_accounts where partner_id = pg_temp.v('ptA')) <> 2 then raise exception 'P1: nhiều người phải gắn được cùng một khách'; end if;
  raise notice 'P1b OK: mời 2 người cho khách A, 1 người cho khách B; chặn gắn nhầm';
end $$;

-- nội bộ chuẩn bị tài liệu: bản vẽ (xin khách duyệt), biên bản thử áp (chưa chia sẻ), tài liệu của khách B
do $$
declare d1 uuid; d2 uuid; d3 uuid;
begin
  d1 := portal_doc_register(pg_temp.v('prA'), 'drawing', 'Bản vẽ chế tạo rev A', pg_temp.v('prA') || '/d1/ban-ve.pdf', 'ban-ve.pdf', 1000, 'application/pdf');
  d2 := portal_doc_register(pg_temp.v('prA'), 'pressure_test', 'Biên bản thử áp (nội bộ, chưa chia sẻ)', pg_temp.v('prA') || '/d2/thu-ap.pdf', 'thu-ap.pdf', 500, 'application/pdf');
  d3 := portal_doc_register(pg_temp.v('prB'), 'drawing', 'Bản vẽ của khách B', pg_temp.v('prB') || '/d3/ban-ve-b.pdf', 'ban-ve-b.pdf', 800, 'application/pdf');
  insert into t values ('d1', d1::text), ('d2', d2::text), ('d3', d3::text);
  begin perform portal_doc_register(pg_temp.v('prA'), 'drawing', 'Gắn nhầm', pg_temp.v('prB') || '/x.pdf'); raise exception 'P1: gắn tệp của đơn khác';
  exception when others then if sqlerrm ~ '^P[0-9]' or sqlerrm not like '%bắt đầu bằng mã nội bộ%' then raise; end if; end;
  perform portal_doc_share(d1, true, true);      -- chia sẻ + xin khách duyệt
  perform portal_doc_share(d3, true, true);
  -- d2 KHÔNG chia sẻ
  if (select approval_status from shared_documents where id = d1) <> 'pending' then raise exception 'P1: bản vẽ phải ở trạng thái chờ duyệt'; end if;
  begin perform portal_doc_share(d2, true, true); raise exception 'P1: xin duyệt cho biên bản thử áp';
  exception when others then if sqlerrm ~ '^P[0-9]' or sqlerrm not like '%Chỉ bản vẽ%' then raise; end if; end;
  begin insert into portal_deliveries(project_id, planned_date, qty, status) values (pg_temp.v('prA'), current_date + 25, 1, 'planned'); raise exception 'P1: sales ghi thẳng bảng lịch giao';
  exception when insufficient_privilege then null; end;
  raise notice 'P1c OK: tài liệu đăng ký, chỉ chia sẻ khi nội bộ bấm; bảng ghi qua RPC';
end $$;
select portal_delivery_save(null, pg_temp.v('prA'), current_date + 25, 1, 'planned', null, 'Giao tại xưởng');
select portal_delivery_save(null, pg_temp.v('prB'), current_date + 40, 1, 'planned', null, 'Lịch của khách B');
reset role;

-- ---------- [P2] Khách A: chỉ thấy đơn của mình ----------
set role authenticated;
select set_config('request.jwt.claim.sub', (select v from t where k = 'uA1'), false);
do $$
declare r jsonb; txt text;
begin
  r := portal_projects();
  if jsonb_array_length(r) <> 1 or r->0->>'code' <> (select v from t where k = 'codeA') then raise exception 'P2: khách A phải thấy đúng 1 đơn của mình: %', r; end if;
  r := portal_project((select v from t where k = 'codeA'));
  txt := r::text;
  if jsonb_array_length(r->'steps') <> 10 then raise exception 'P2: phải có 10 mốc T0–T9'; end if;
  if jsonb_array_length(r->'documents') <> 1 then raise exception 'P2: chỉ thấy tài liệu ĐÃ chia sẻ (1), thấy %', jsonb_array_length(r->'documents'); end if;
  if txt like '%Biên bản thử áp (nội bộ%' then raise exception 'P2: lộ tài liệu chưa chia sẻ'; end if;
  if txt like '%NOI-BO-SECRET%' or txt like '%situation%' or txt like '%unit_price%' or txt like '%cost%' then raise exception 'P2: lộ thông tin nội bộ / giá'; end if;
  if jsonb_array_length(r->'deliveries') <> 1 or r->'deliveries'->0->>'note' <> 'Giao tại xưởng' then raise exception 'P2: lịch giao sai: %', r->'deliveries'; end if;
  raise notice 'P2a OK: khách A thấy 1 đơn, 10 mốc, 1 tài liệu chia sẻ, 1 lịch giao; không lộ ghi chú nội bộ';
  begin perform portal_project((select v from t where k = 'codeB')); raise exception 'P2: khách A mở được đơn của B';
  exception when others then if sqlerrm ~ '^P[0-9]' or sqlerrm not like '%Không tìm thấy đơn hàng%' then raise; end if; end;
  begin perform portal_project('DA-9999-0000'); raise exception 'P2: lẽ ra không tìm thấy';
  exception when others then if sqlerrm ~ '^P[0-9]' or sqlerrm not like '%Không tìm thấy đơn hàng%' then raise; end if; end;
  raise notice 'P2b OK: mã đơn của khách khác và mã không tồn tại cho cùng một thông báo (không lộ sự tồn tại)';
end $$;

-- khách A không đọc/ghi được bất kỳ bảng nội bộ nào (quét toàn bộ bảng + view public)
do $$
declare r record; n bigint; bad text := ''; scanned int := 0;
begin
  for r in select c.relname from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname = 'public' and c.relkind in ('r','v','p') loop
    begin
      execute format('select count(*) from public.%I', r.relname) into n; scanned := scanned + 1;
      if n > (case when r.relname = 'profiles' then 1 else 0 end) then bad := bad || r.relname || '=' || n || ' '; end if;
    exception when insufficient_privilege then null; end;
  end loop;
  if bad <> '' then raise exception 'P2: khách đọc được dữ liệu nội bộ: %', bad; end if;
  raise notice 'P2c OK: khách A không đọc được dòng nào ở % bảng/view public (chỉ hồ sơ của chính mình)', scanned;
  if (select count(*) from profiles) <> 1 then raise exception 'P2: khách chỉ được thấy hồ sơ của chính mình'; end if;
  begin update profiles set role_id = 'admin' where id = auth.uid(); if found then raise exception 'P2: khách tự nâng quyền'; end if;
  exception when insufficient_privilege or others then if sqlerrm like 'P2:%' then raise; end if; end;
  begin insert into portal_accounts(user_id, partner_id) values (auth.uid(), (select v::uuid from t where k = 'ptB')); raise exception 'P2: khách tự gắn sang khách B';
  exception when insufficient_privilege or others then if sqlerrm like 'P2:%' then raise; end if; end;
  begin insert into projects(name) values ('lậu'); raise exception 'P2: khách tạo được đơn';
  exception when insufficient_privilege or others then if sqlerrm like 'P2:%' then raise; end if; end;
  begin insert into shared_documents(project_id, title, file_path, shared) values ((select v::uuid from t where k = 'prA'), 'lậu', 'x', true); raise exception 'P2: khách ghi tài liệu';
  exception when insufficient_privilege or others then if sqlerrm like 'P2:%' then raise; end if; end;
  raise notice 'P2d OK: khách không tự nâng quyền, không tự đổi khách, không tạo đơn/tài liệu';
end $$;

-- RPC nội bộ phải từ chối khách
do $$
declare f text; blocked int := 0;
begin
  begin perform ceo_dashboard(); raise exception 'P2: khách gọi được dashboard CEO'; exception when others then if sqlerrm like 'P2:%' then raise; end if; blocked := blocked + 1; end;
  begin perform gobot_active_orders(); raise exception 'P2: khách gọi được gobot_active_orders'; exception when others then if sqlerrm like 'P2:%' then raise; end if; blocked := blocked + 1; end;
  begin perform gobot_order_status((select v from t where k = 'codeB')); raise exception 'P2: khách hỏi tiến độ đơn B qua bot'; exception when others then if sqlerrm like 'P2:%' then raise; end if; blocked := blocked + 1; end;
  begin perform portal_invite_customer((select v::uuid from t where k = 'ptA'), 'z@kh-a.vn', 'Z', null); raise exception 'P2: khách mời thêm tài khoản'; exception when others then if sqlerrm like 'P2:%' then raise; end if; blocked := blocked + 1; end;
  begin perform portal_doc_share((select v::uuid from t where k = 'd2'), true, false); raise exception 'P2: khách tự chia sẻ tài liệu'; exception when others then if sqlerrm like 'P2:%' then raise; end if; blocked := blocked + 1; end;
  begin perform portal_attach_document((select v::uuid from t where k = 'prA'), 'other', 'x', 'y'); raise exception 'P2: khách gọi hàm gắn tài liệu của module'; exception when others then if sqlerrm like 'P2:%' then raise; end if; blocked := blocked + 1; end;
  begin perform portal_delivery_rows((select v::uuid from t where k = 'prB')); raise exception 'P2: khách gọi thẳng hàm lịch giao với id đơn bất kỳ'; exception when others then if sqlerrm like 'P2:%' then raise; end if; blocked := blocked + 1; end;
  raise notice 'P2e OK: % RPC nội bộ / hàm trợ giúp từ chối khách', blocked;
end $$;

-- ---------- [P3] Khách gửi yêu cầu; người phụ trách nhận thông báo ----------
do $$
declare r jsonb; v_req uuid;
begin
  r := portal_submit_request((select v from t where k = 'codeA'), 'schedule', 'Xin xác nhận lịch giao', 'Chúng tôi cần giao trước ngày 20, nhờ ALDA xác nhận.');
  v_req := (r->>'id')::uuid; insert into t values ('reqA', v_req::text);
  if r->>'code' not like 'YC-%' then raise exception 'P3: mã yêu cầu phải dạng YC-…, được %', r->>'code'; end if;
  begin perform portal_submit_request((select v from t where k = 'codeB'), 'other', 'Hỏi đơn B', 'Nội dung'); raise exception 'P3: gửi yêu cầu cho đơn của khách khác';
  exception when others then if sqlerrm ~ '^P[0-9]' or sqlerrm not like '%Không tìm thấy đơn hàng%' then raise; end if; end;
  begin perform portal_submit_request((select v from t where k = 'codeA'), 'other', '', 'x'); raise exception 'P3: chấp nhận tiêu đề rỗng';
  exception when others then if sqlerrm ~ '^P[0-9]' or sqlerrm not like '%tiêu đề%' then raise; end if; end;
  perform portal_request_message(v_req, 'Bổ sung: giao tại công trình Bắc Ninh.');
  raise notice 'P3a OK: khách A gửi yêu cầu % + bổ sung ý kiến', r->>'code';
end $$;
reset role;
do $$
begin
  if (select count(*) from notifications where user_id = '00000000-0000-0000-0000-0000000060a2' and title like 'Khách gửi yêu cầu%') <> 1 then
    raise exception 'P3: người phụ trách đơn (owner) phải nhận đúng 1 thông báo yêu cầu mới'; end if;
  if (select count(*) from notifications where user_id = '00000000-0000-0000-0000-0000000060a2' and title like 'Khách bổ sung%') <> 1 then
    raise exception 'P3: owner phải nhận thông báo ý kiến bổ sung'; end if;
  if exists (select 1 from notifications where user_id in (select user_id from portal_accounts)) then raise exception 'P3: không được gửi thông báo nội bộ cho khách'; end if;
  raise notice 'P3b OK: người phụ trách đơn nhận thông báo trong app (link %)',
    (select link from notifications where user_id = '00000000-0000-0000-0000-0000000060a2' and title like 'Khách gửi yêu cầu%');
end $$;

-- khách A2 (cùng công ty) thấy yêu cầu của đồng nghiệp; khách B không thấy
set role authenticated;
select set_config('request.jwt.claim.sub', (select v from t where k = 'uA2'), false);
do $$ begin
  if jsonb_array_length(portal_project((select v from t where k = 'codeA'))->'requests') <> 1 then raise exception 'P3: người cùng công ty phải thấy yêu cầu chung'; end if;
  raise notice 'P3c OK: nhiều người cùng một khách dùng chung dữ liệu đơn';
end $$;
select set_config('request.jwt.claim.sub', (select v from t where k = 'uB1'), false);
do $$ begin
  if jsonb_array_length(portal_projects()) <> 1 or portal_projects()->0->>'code' <> (select v from t where k = 'codeB') then raise exception 'P3: khách B phải chỉ thấy đơn B'; end if;
  begin perform portal_request_message((select v::uuid from t where k = 'reqA'), 'chen vào'); raise exception 'P3: khách B nhắn vào yêu cầu của A';
  exception when others then if sqlerrm ~ '^P[0-9]' or sqlerrm not like '%Không tìm thấy yêu cầu%' then raise; end if; end;
  raise notice 'P3d OK: khách B không thấy / không nhắn được vào yêu cầu của A';
end $$;

-- ---------- [P4] Duyệt bản vẽ online (mốc T4) ----------
do $$ begin
  begin perform portal_approve_drawing((select v::uuid from t where k = 'd1'), true, null); raise exception 'P4: khách B duyệt bản vẽ của A';
  exception when others then if sqlerrm ~ '^P[0-9]' or sqlerrm not like '%Không tìm thấy bản vẽ%' then raise; end if; end;
  begin perform portal_approve_drawing((select v::uuid from t where k = 'd2'), true, null); raise exception 'P4: duyệt tài liệu chưa chia sẻ';
  exception when others then if sqlerrm ~ '^P[0-9]' or sqlerrm not like '%Không tìm thấy bản vẽ%' then raise; end if; end;
  raise notice 'P4a OK: khách B không duyệt được bản vẽ của A / tài liệu chưa chia sẻ';
end $$;
select set_config('request.jwt.claim.sub', (select v from t where k = 'uA1'), false);
do $$
declare r jsonb;
begin
  begin perform portal_approve_drawing((select v::uuid from t where k = 'd1'), false, null); raise exception 'P4: từ chối mà không có lý do';
  exception when others then if sqlerrm ~ '^P[0-9]' or sqlerrm not like '%lý do%' then raise; end if; end;
  r := portal_approve_drawing((select v::uuid from t where k = 'd1'), true, 'Đồng ý, tiến hành chế tạo');
  begin perform portal_approve_drawing((select v::uuid from t where k = 'd1'), true, null); raise exception 'P4: duyệt hai lần';
  exception when others then if sqlerrm ~ '^P[0-9]' or sqlerrm not like '%không ở trạng thái chờ%' then raise; end if; end;
  if r->>'status' <> 'approved' then raise exception 'P4: kết quả sai %', r; end if;
  raise notice 'P4b OK: khách A duyệt bản vẽ (không duyệt lặp được)';
end $$;
reset role;
do $$
declare d shared_documents%rowtype;
begin
  select * into d from shared_documents where id = (select v::uuid from t where k = 'd1');
  if d.approval_status <> 'approved' or d.customer_decided_by <> (select v::uuid from t where k = 'uA1') or d.customer_decided_at is null then
    raise exception 'P4: phải ghi người duyệt + thời điểm: %', row_to_json(d); end if;
  if (select progress from project_steps where project_id = (select v::uuid from t where k = 'prA') and name like 'T4%') <> 100 then
    raise exception 'P4: mốc T4 phải 100%% sau khi khách duyệt'; end if;
  if (select progress from project_steps where project_id = (select v::uuid from t where k = 'prB') and name like 'T4%') <> 0 then
    raise exception 'P4: mốc T4 của đơn B không được đổi'; end if;
  if (select count(*) from notifications where user_id = '00000000-0000-0000-0000-0000000060a2' and title like 'Khách đã duyệt bản vẽ%') <> 1 then
    raise exception 'P4: owner phải nhận thông báo đã duyệt bản vẽ'; end if;
  raise notice 'P4c OK: ghi người duyệt (%) + lúc %, T4=100%%, owner được báo', (select full_name from profiles where id = d.customer_decided_by), d.customer_decided_at;
end $$;

-- ---------- [P5] Tệp (Storage): khách chỉ đọc tệp đã chia sẻ cho đúng mình ----------
set role authenticated;
select set_config('request.jwt.claim.sub', (select v from t where k = 'uA1'), false);
do $$
declare pa text := (select v from t where k = 'prA'); pb text := (select v from t where k = 'prB');
begin
  if not portal_can_read_file('portal-docs', pa || '/d1/ban-ve.pdf') then raise exception 'P5: khách A phải đọc được bản vẽ đã chia sẻ'; end if;
  if portal_can_read_file('portal-docs', pa || '/d2/thu-ap.pdf') then raise exception 'P5: lộ tệp chưa chia sẻ'; end if;
  if portal_can_read_file('portal-docs', pb || '/d3/ban-ve-b.pdf') then raise exception 'P5: khách A đọc tệp của khách B'; end if;
  if portal_can_read_file('po-files', pa || '/d1/ban-ve.pdf') then raise exception 'P5: đúng đường dẫn nhưng sai bucket'; end if;
  raise notice 'P5a OK: quyền đọc tệp theo từng tài liệu chia sẻ';
end $$;
-- nội bộ (sales) bỏ chia sẻ → khách mất quyền ngay
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000060a2',false);
do $$ begin
  begin perform portal_doc_share((select v::uuid from t where k = 'd1'), false); raise exception 'P5: gỡ chia sẻ bản vẽ khách đã duyệt';
  exception when others then if sqlerrm ~ '^P[0-9]' or sqlerrm not like '%đã duyệt%' then raise; end if; end;
  begin perform portal_doc_delete((select v::uuid from t where k = 'd1')); raise exception 'P5: sales xoá tài liệu';
  exception when others then if sqlerrm ~ '^P[0-9]' or sqlerrm not like '%quyền%' then raise; end if; end;
  raise notice 'P5b OK: bản vẽ khách đã duyệt không bị gỡ/xoá';
end $$;
reset role;
update shared_documents set shared = false, approval_status = 'none' where id = (select v::uuid from t where k = 'd1');   -- giả lập quản trị gỡ
set role authenticated;
select set_config('request.jwt.claim.sub', (select v from t where k = 'uA1'), false);
do $$ begin
  if portal_can_read_file('portal-docs', (select v from t where k = 'prA') || '/d1/ban-ve.pdf') then raise exception 'P5: gỡ chia sẻ rồi mà khách vẫn đọc được'; end if;
  raise notice 'P5c OK: gỡ chia sẻ → khách mất quyền đọc tệp';
end $$;
reset role;

-- ---------- [P6] Khoá tài khoản ----------
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000060a2',false);
select portal_account_set_active((select v::uuid from t where k = 'uA2'), false);
select set_config('request.jwt.claim.sub', (select v from t where k = 'uA2'), false);
do $$ begin
  begin perform portal_projects(); raise exception 'P6: tài khoản đã khoá vẫn đọc được';
  exception when others then if sqlerrm ~ '^P[0-9]' or sqlerrm not like '%không thuộc cổng%' then raise; end if; end;
  raise notice 'P6 OK: tài khoản bị khoá không dùng được cổng';
end $$;
reset role;

-- ---------- [P7] Nhân viên nội bộ không bị ảnh hưởng bởi chính sách chặn khách ----------
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000060a1',false);   -- admin
do $$ begin
  if (select count(*) from projects) < 2 then raise exception 'P7: admin phải đọc được projects'; end if;
  if (select count(*) from profiles) < 4 then raise exception 'P7: admin phải đọc được toàn bộ profiles'; end if;
  if (select count(*) from portal_requests_v) <> 1 or (select count(*) from portal_documents_v) < 2 then raise exception 'P7: admin phải thấy yêu cầu và tài liệu qua view'; end if;
  perform portal_request_reply((select v::uuid from t where k = 'reqA'), 'ALDA xác nhận lịch giao 20/12.', 'answered');
  raise notice 'P7a OK: admin đọc đầy đủ + trả lời yêu cầu của khách';
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000060a3',false);   -- base: không có quyền portal
do $$ begin
  if (select count(*) from portal_requests_v) <> 0 or (select count(*) from portal_accounts_v) <> 0 or (select count(*) from shared_documents) <> 0 then
    raise exception 'P7: role không có quyền portal vẫn đọc được dữ liệu cổng'; end if;
  raise notice 'P7b OK: role không có quyền portal không thấy dữ liệu cổng';
end $$;
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', (select v from t where k = 'uA1'), false);
do $$ declare r jsonb; begin
  r := portal_project((select v from t where k = 'codeA'));
  if r->'requests'->0->'messages'->2->>'from_customer' <> 'false' then raise exception 'P7: khách phải thấy câu trả lời của ALDA'; end if;
  raise notice 'P7c OK: khách A thấy câu trả lời của ALDA trong yêu cầu';
end $$;
reset role;

-- ---------- [P8] Dashboard CEO ----------
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000060a1',false);
do $$
declare d jsonb; k text; errs text := '';
begin
  d := ceo_dashboard();
  for k in select jsonb_object_keys(d) loop
    if jsonb_typeof(d->k) = 'object' and d->k ? 'error' then errs := errs || k || ': ' || (d->k->>'error') || '; '; end if;
  end loop;
  if errs <> '' then raise exception 'P8: khối dashboard lỗi: %', errs; end if;
  if jsonb_array_length(d->'orders'->'funnel') <> 11 then raise exception 'P8: phễu phải có 11 cột (T0–T9 + xong mọi mốc)'; end if;
  if (d->'orders'->>'active')::int < 2 then raise exception 'P8: số đơn đang chạy sai'; end if;
  if (d->'portal'->>'requests_open')::int <> 0 then raise exception 'P8: yêu cầu đã trả lời không còn "mở"? %', d->'portal'; end if;
  raise notice 'P8a OK: ceo_dashboard — % đơn đang chạy, phễu 11 cột, các khối: %', d->'orders'->>'active', (select string_agg(jsonb_object_keys, ',') from (select jsonb_object_keys(d)) x);
  if jsonb_typeof(ai_company_snapshot()->'orders') <> 'object' then raise exception 'P8: ai_company_snapshot lỗi'; end if;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000060a2',false);   -- sales: chưa được cấp ceo_dashboard
do $$ begin
  begin perform ceo_dashboard(); raise exception 'P8: sales xem được dashboard CEO';
  exception when others then if sqlerrm ~ '^P[0-9]' or sqlerrm not like '%quyền%' then raise; end if; end;
  raise notice 'P8b OK: role chưa được cấp ceo_dashboard bị chặn';
end $$;
reset role;
-- cấp thêm module cho một role khác → có quyền
insert into role_permissions(role_id, module, action, allowed) values ('sales','ceo_dashboard','view',true) on conflict do nothing;
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000060a2',false);
do $$ begin perform ceo_dashboard(); raise notice 'P8c OK: cấp ceo_dashboard cho role khác thì xem được'; end $$;
reset role;
delete from role_permissions where role_id = 'sales' and module = 'ceo_dashboard';

-- ---------- [P9] Bảng tạo SAU migration cổng cũng tự bị chặn khách (event trigger / portal_harden) ----------
create table public.zz_portal_probe(id int, secret text);
insert into zz_portal_probe values (1, 'x');
alter table zz_portal_probe enable row level security;
create policy zz_open on zz_portal_probe for select using (auth.uid() is not null);   -- mẫu chính sách "ai đăng nhập cũng đọc" (sai kiểu hay gặp)
grant select on zz_portal_probe to authenticated;
do $$ begin
  if not exists (select 1 from pg_policies where tablename = 'zz_portal_probe' and policyname = 'portal_no_customer') then
    perform portal_harden();     -- môi trường không cho tạo event trigger → phải gọi portal_harden() sau khi áp mọi migration
    raise notice 'P9: event trigger không có, đã chạy portal_harden() thủ công';
  end if;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub', (select v from t where k = 'uB1'), false);
do $$ begin
  if (select count(*) from zz_portal_probe) <> 0 then raise exception 'P9: bảng mới (policy mở cho mọi người đăng nhập) vẫn lộ cho khách'; end if;
  raise notice 'P9 OK: bảng mới tạo sau cũng bị chặn khách';
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000060a1',false);
do $$ begin
  if (select count(*) from zz_portal_probe) <> 1 then raise exception 'P9: nhân viên nội bộ vẫn phải đọc được bảng mới'; end if;
end $$;
reset role;
drop table zz_portal_probe;

\echo 'TẤT CẢ KIỂM THỬ CỔNG B2B + DASHBOARD CEO ĐẠT'
