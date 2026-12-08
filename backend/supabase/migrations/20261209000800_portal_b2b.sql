-- 0080 — HẠNG MỤC 8: CỔNG B2B (khách hàng doanh nghiệp xem tiến độ, tài liệu, gửi yêu cầu, duyệt bản vẽ)
--
-- Nguyên tắc cách ly (nhiều lớp):
--   1. Khách = role `customer` + một dòng portal_accounts (user → partner). Nhiều người dùng chung một partner.
--   2. Khách KHÔNG có quyền module nào (has_perm luôn false) và KHÔNG đọc/ghi trực tiếp bảng nào:
--      chính sách RESTRICTIVE `portal_no_customer` được gắn vào MỌI bảng public (kể cả bảng tạo sau, qua event trigger).
--   3. Khách chỉ làm việc qua các RPC `portal_*` (security definer). Mọi RPC đều lọc theo my_partner();
--      mã đơn của khách khác trả về "Không tìm thấy" (không lộ việc mã đó có tồn tại).
--   4. Dữ liệu trả cho khách là danh sách cột được CHỌN SẴN: không giá vốn, giá mua, tình trạng nội bộ (situation), lý do vướng.
--   5. Tệp: bucket private `portal-docs` (hoặc bucket khác do module khác gắn vào qua shared_documents.bucket);
--      khách chỉ đọc được object có dòng shared_documents shared = true thuộc đơn của khách.

-- ============ Role & quyền ============
insert into roles(id, name, base_role, active, sort) values ('customer', 'Khách hàng (cổng B2B)', null, true, 90)
on conflict (id) do nothing;

-- module `portal` (nội bộ quản lý cổng): view/create/update/delete
insert into role_permissions(role_id, module, action, allowed) values
  ('sales','portal','view',true), ('sales','portal','create',true), ('sales','portal','update',true),
  ('engineer','portal','view',true), ('engineer','portal','create',true), ('engineer','portal','update',true),
  ('qc','portal','view',true), ('qc','portal','create',true),
  ('production','portal','view',true)
on conflict do nothing;

-- ============ Hàm nhận diện khách ============
create or replace function is_customer() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role_id = 'customer');
$$;

-- ============ Liên kết tài khoản ↔ khách hàng (partner) ============
create table if not exists portal_accounts (
  user_id uuid primary key references profiles(id) on delete cascade,
  partner_id uuid not null references partners(id),
  active boolean not null default true,
  invited_by uuid references profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists portal_accounts_partner_idx on portal_accounts(partner_id);

create or replace function my_partner() returns uuid
language sql stable security definer set search_path = public as $$
  select a.partner_id from portal_accounts a join profiles p on p.id = a.user_id
   where a.user_id = auth.uid() and a.active and p.active and p.role_id = 'customer';
$$;

-- ============ Tài liệu chia sẻ (bảng DÙNG CHUNG: module khác gắn file bằng portal_attach_document) ============
create table if not exists shared_documents (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  kind text not null default 'other'
    check (kind in ('drawing','pressure_test','quality_dossier','delivery_record','certificate','photo','other')),
  title text not null,
  note text,
  bucket text not null default 'portal-docs',
  file_path text not null,
  file_name text,
  size bigint not null default 0,
  mime text,
  version int not null default 1,
  replaces_id uuid references shared_documents(id) on delete set null,
  source_table text, source_id uuid,                       -- module nguồn (vd 'qc_inspections')
  shared boolean not null default false,                   -- nội bộ đánh dấu "chia sẻ cho khách"
  shared_by uuid references profiles(id), shared_at timestamptz,
  approval_status text not null default 'none' check (approval_status in ('none','pending','approved','rejected')),
  approval_requested_at timestamptz,
  customer_decided_by uuid references profiles(id), customer_decided_at timestamptz, customer_comment text,
  uploaded_by uuid default auth.uid() references profiles(id),
  created_at timestamptz not null default now(),
  check (approval_status = 'none' or kind = 'drawing'),
  check (not (approval_status <> 'none' and not shared))
);
create index if not exists shared_documents_project_idx on shared_documents(project_id, kind);
create unique index if not exists shared_documents_path_idx on shared_documents(bucket, file_path);

-- ============ Yêu cầu / ý kiến của khách theo mã đơn ============
create table if not exists portal_requests (
  id uuid primary key default gen_random_uuid(),
  code text unique,                                         -- YC-2612-0001
  project_id uuid not null references projects(id) on delete cascade,
  partner_id uuid not null references partners(id),
  author_id uuid not null default auth.uid() references profiles(id),
  kind text not null default 'question' check (kind in ('question','change','schedule','quality','other')),
  subject text not null check (length(subject) between 1 and 200),
  status text not null default 'open' check (status in ('open','answered','closed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists portal_requests_project_idx on portal_requests(project_id, created_at desc);
drop trigger if exists trg_code on portal_requests;
create trigger trg_code before insert on portal_requests for each row execute function set_doc_code('YC');

create table if not exists portal_request_messages (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references portal_requests(id) on delete cascade,
  author_id uuid not null default auth.uid() references profiles(id),
  from_customer boolean not null,
  body text not null check (length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);
create index if not exists portal_request_messages_idx on portal_request_messages(request_id, created_at);

-- ============ Lịch giao hàng (chia sẻ cho khách) ============
create table if not exists portal_deliveries (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  planned_date date not null,
  qty numeric check (qty is null or qty > 0),
  status text not null default 'planned' check (status in ('planned','shipped','delivered','cancelled')),
  actual_date date,
  note text,                                                -- ghi chú hiển thị cho khách
  created_by uuid default auth.uid() references profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists portal_deliveries_project_idx on portal_deliveries(project_id, planned_date);

-- ============ Nhật ký hoạt động cổng (truy vết hành động của khách) ============
create table if not exists portal_events (
  id bigint generated always as identity primary key,
  project_id uuid references projects(id) on delete cascade,
  partner_id uuid references partners(id),
  actor_id uuid default auth.uid() references profiles(id),
  event text not null,
  detail jsonb,
  at timestamptz not null default now()
);
create index if not exists portal_events_project_idx on portal_events(project_id, at desc);

-- ============ RLS cho bảng của cổng: nội bộ đọc theo quyền `portal`; ghi chỉ qua RPC ============
do $$
declare t text;
begin
  foreach t in array array['portal_accounts','shared_documents','portal_requests','portal_request_messages','portal_deliveries','portal_events'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %I on %I', t || '_sel', t);
    execute format('create policy %I on %I for select using (has_perm(''portal'',''view''))', t || '_sel', t);
    execute format('revoke insert, update, delete on %I from authenticated, anon', t);
  end loop;
end $$;

-- ============ Hàm tiện ích nội bộ ============
create or replace function portal_today() returns date language sql stable as $$
  select (now() at time zone 'Asia/Ho_Chi_Minh')::date
$$;

-- người phụ trách đơn: owner dự án → owner khách hàng → người tạo đơn bán → người tạo dự án → các quản trị viên
create or replace function portal_project_owners(p_project uuid) returns setof uuid
language plpgsql stable security definer set search_path = public as $$
declare v uuid; found_any boolean := false;
begin
  for v in
    select x from (
      select p.owner_id x, 1 o from projects p where p.id = p_project
      union all select c.owner_id, 2 from projects p join partners c on c.id = p.customer_id where p.id = p_project
      union all select so.created_by, 3 from projects p join sales_orders so on so.id = p.sales_order_id where p.id = p_project
      union all select p.created_by, 4 from projects p where p.id = p_project
    ) q where x is not null order by o
  loop
    if exists (select 1 from profiles where id = v and active and role_id <> 'customer') then
      found_any := true; return next v; exit;
    end if;
  end loop;
  if not found_any then
    return query select id from profiles where role_id = 'admin' and active;
  end if;
end $$;

create or replace function portal_notify_staff(p_project uuid, p_title text, p_body text, p_link text) returns void
language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  for v in select distinct * from portal_project_owners(p_project) loop
    perform notify(v, p_title, p_body, p_link);
  end loop;
end $$;

-- đọc được tệp? (dùng cho policy Storage của khách)
create or replace function portal_can_read_file(p_bucket text, p_name text) returns boolean
language sql stable security definer set search_path = public as $$
  select my_partner() is not null and exists (
    select 1 from shared_documents d join projects p on p.id = d.project_id
     where d.bucket = p_bucket and d.file_path = p_name and d.shared and p.customer_id = my_partner());
$$;

-- Nhãn trạng thái đơn cho khách (ẩn trạng thái nội bộ như 'blocked', 'paused')
create or replace function portal_status_label(p_status text) returns text language sql immutable as $$
  select case p_status
    when 'planning' then 'Đang chuẩn bị' when 'waiting_tech' then 'Đang thiết kế / kỹ thuật'
    when 'producing' then 'Đang sản xuất' when 'done' then 'Hoàn thành' when 'cancelled' then 'Đã huỷ'
    else 'Đang xử lý' end
$$;

-- ============ Storage: bucket private ============
insert into storage.buckets(id, name, public) values ('portal-docs', 'portal-docs', false) on conflict (id) do nothing;
drop policy if exists portal_storage_read on storage.objects;
create policy portal_storage_read on storage.objects for select to authenticated
  using (bucket_id = 'portal-docs' and has_perm('portal', 'view'));
drop policy if exists portal_storage_insert on storage.objects;
create policy portal_storage_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'portal-docs' and has_perm('portal', 'create'));
drop policy if exists portal_storage_delete on storage.objects;
create policy portal_storage_delete on storage.objects for delete to authenticated
  using (bucket_id = 'portal-docs' and has_perm('portal', 'create')
         and not exists (select 1 from shared_documents d where d.bucket = 'portal-docs' and d.file_path = name));
-- khách đọc tệp ở bất kỳ bucket nào, NHƯNG chỉ khi tệp đã được chia sẻ cho đúng khách đó
drop policy if exists portal_customer_read on storage.objects;
create policy portal_customer_read on storage.objects for select to authenticated
  using (portal_can_read_file(bucket_id, name));

-- ============ Views cho màn hình nội bộ (lọc theo quyền `portal`) ============
create or replace view portal_partners_v as
select c.id, c.code, c.name from partners c
 where c.active and c.kind in ('customer','both') and has_perm('portal','view');

create or replace view portal_projects_v as
select p.id, p.code, p.name, p.status, p.due_date, p.customer_id, c.name as customer_name, p.owner_id
  from projects p left join partners c on c.id = p.customer_id
 where has_perm('portal','view');

create or replace view portal_accounts_v as
select a.user_id, a.partner_id, a.active, a.created_at, c.code as partner_code, c.name as partner_name,
       pr.email, pr.full_name,
       coalesce((u.raw_user_meta_data->>'must_change_password')::boolean, false) as must_change_password
  from portal_accounts a
  join partners c on c.id = a.partner_id
  join profiles pr on pr.id = a.user_id
  left join auth.users u on u.id = a.user_id
 where has_perm('portal','view');

create or replace view portal_documents_v as
select d.*, p.code as project_code, p.name as project_name, c.name as customer_name,
       u.full_name as decided_by_name, s.full_name as shared_by_name
  from shared_documents d
  join projects p on p.id = d.project_id
  left join partners c on c.id = p.customer_id
  left join profiles u on u.id = d.customer_decided_by
  left join profiles s on s.id = d.shared_by
 where has_perm('portal','view');

create or replace view portal_requests_v as
select r.id, r.code, r.project_id, r.partner_id, r.kind, r.subject, r.status, r.created_at, r.updated_at,
       p.code as project_code, p.name as project_name, c.name as customer_name, a.full_name as author_name,
       (select count(*) from portal_request_messages m where m.request_id = r.id) as messages,
       (select m.body from portal_request_messages m where m.request_id = r.id order by m.created_at limit 1) as first_body,
       (select m.from_customer from portal_request_messages m where m.request_id = r.id order by m.created_at desc limit 1) as awaiting_staff
  from portal_requests r
  join projects p on p.id = r.project_id
  join partners c on c.id = r.partner_id
  left join profiles a on a.id = r.author_id
 where has_perm('portal','view');

create or replace view portal_deliveries_v as
select d.*, p.code as project_code, p.name as project_name
  from portal_deliveries d join projects p on p.id = d.project_id
 where has_perm('portal','view');

create or replace view portal_events_v as
select e.id, e.project_id, e.partner_id, e.actor_id, e.event, e.detail, e.at, p.code as project_code, a.full_name as actor_name
  from portal_events e left join projects p on p.id = e.project_id left join profiles a on a.id = e.actor_id
 where has_perm('portal','view');

-- ============ NỘI BỘ: quản lý tài khoản khách ============
create or replace function portal_invite_customer(p_partner uuid, p_email text, p_full_name text, p_password text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions, auth as $$
declare v_email text := lower(trim(coalesce(p_email,''))); v_uid uuid; v_pwd text := nullif(p_password,'');
        v_partner partners%rowtype; v_new boolean := false; v_name text := nullif(trim(coalesce(p_full_name,'')),'');
begin
  if not has_perm('portal','create') then raise exception 'Không có quyền tạo tài khoản khách'; end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Email không hợp lệ'; end if;
  if v_name is null then raise exception 'Nhập họ tên người dùng phía khách'; end if;
  select * into v_partner from partners where id = p_partner and active and kind in ('customer','both');
  if not found then raise exception 'Không tìm thấy khách hàng (hoặc đối tác này không phải khách hàng)'; end if;

  select id into v_uid from auth.users where lower(email) = v_email;
  if v_uid is not null then
    if not exists (select 1 from profiles where id = v_uid and role_id = 'customer') then
      raise exception 'Email này đã là tài khoản nội bộ — dùng email khác cho khách';
    end if;
    if exists (select 1 from portal_accounts where user_id = v_uid and partner_id <> p_partner) then
      raise exception 'Email này đang gắn với khách hàng khác';
    end if;
  else
    v_new := true; v_uid := gen_random_uuid();
    v_pwd := coalesce(v_pwd, 'Alda-' || translate(substr(encode(gen_random_bytes(9), 'base64'), 1, 9), '+/=', 'xyz') || '9');
    if length(v_pwd) < 8 then raise exception 'Mật khẩu tạm tối thiểu 8 ký tự'; end if;
    if to_regclass('auth.identities') is not null then
      insert into auth.users(instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
          raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
          confirmation_token, recovery_token, email_change_token_new, email_change)
        values ('00000000-0000-0000-0000-000000000000', v_uid, 'authenticated', 'authenticated', v_email,
          crypt(v_pwd, gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}'::jsonb,
          jsonb_build_object('full_name', v_name, 'email_verified', true, 'must_change_password', true), now(), now(), '', '', '', '');
      insert into auth.identities(provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
        values (v_uid::text, v_uid, jsonb_build_object('sub', v_uid::text, 'email', v_email, 'email_verified', false, 'phone_verified', false),
                'email', now(), now(), now());
    else  -- môi trường kiểm thử (stub): chỉ có auth.users tối giản
      insert into auth.users(id, email, raw_user_meta_data)
        values (v_uid, v_email, jsonb_build_object('full_name', v_name, 'must_change_password', true));
    end if;
  end if;

  insert into profiles(id, email, full_name, role_id) values (v_uid, v_email, v_name, 'customer')
    on conflict (id) do update set role_id = 'customer', full_name = excluded.full_name, active = true;
  insert into portal_accounts(user_id, partner_id, invited_by) values (v_uid, p_partner, auth.uid())
    on conflict (user_id) do update set partner_id = excluded.partner_id, active = true;
  insert into portal_events(partner_id, event, detail)
    values (p_partner, 'account_invited', jsonb_build_object('email', v_email, 'new_user', v_new));

  return jsonb_build_object('user_id', v_uid, 'email', v_email, 'partner', v_partner.name, 'new_user', v_new,
                            'temp_password', case when v_new then v_pwd end);
end $$;

create or replace function portal_reset_customer_password(p_user uuid, p_password text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions, auth as $$
declare v_pwd text := nullif(p_password,'');
begin
  if not has_perm('portal','create') then raise exception 'Không có quyền'; end if;
  if not exists (select 1 from portal_accounts a join profiles p on p.id = a.user_id where a.user_id = p_user and p.role_id = 'customer') then
    raise exception 'Không phải tài khoản khách';
  end if;
  v_pwd := coalesce(v_pwd, 'Alda-' || translate(substr(encode(gen_random_bytes(9), 'base64'), 1, 9), '+/=', 'xyz') || '9');
  if length(v_pwd) < 8 then raise exception 'Mật khẩu tạm tối thiểu 8 ký tự'; end if;
  if exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'encrypted_password') then
    execute 'update auth.users set encrypted_password = crypt($1, gen_salt(''bf'')), updated_at = now(),
             raw_user_meta_data = coalesce(raw_user_meta_data,''{}''::jsonb) || ''{"must_change_password":true}''::jsonb where id = $2' using v_pwd, p_user;
  else
    update auth.users set raw_user_meta_data = coalesce(raw_user_meta_data,'{}'::jsonb) || '{"must_change_password":true}'::jsonb where id = p_user;
  end if;
  return jsonb_build_object('user_id', p_user, 'temp_password', v_pwd);
end $$;

create or replace function portal_account_set_active(p_user uuid, p_active boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not has_perm('portal','update') then raise exception 'Không có quyền'; end if;
  if not exists (select 1 from portal_accounts where user_id = p_user) then raise exception 'Không tìm thấy tài khoản khách'; end if;
  update portal_accounts set active = p_active where user_id = p_user;
  update profiles set active = p_active where id = p_user and role_id = 'customer';
end $$;

-- ============ NỘI BỘ: tài liệu chia sẻ ============
-- Hàm cho module khác (QC, Bán hàng, Kỹ thuật…) gắn tệp vào mã đơn từ code server (security definer của họ).
-- KHÔNG cấp cho người dùng web. Mặc định chưa chia sẻ: nội bộ phải bấm "chia sẻ cho khách".
create or replace function portal_attach_document(p_project uuid, p_kind text, p_title text, p_path text,
  p_file_name text default null, p_size bigint default 0, p_mime text default null, p_note text default null,
  p_bucket text default 'portal-docs', p_source_table text default null, p_source_id uuid default null,
  p_replaces uuid default null, p_share boolean default false) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_ver int := 1;
begin
  if not exists (select 1 from projects where id = p_project) then raise exception 'Không tìm thấy mã đơn'; end if;
  if coalesce(trim(p_title),'') = '' or coalesce(trim(p_path),'') = '' then raise exception 'Thiếu tên hoặc đường dẫn tệp'; end if;
  if p_replaces is not null then
    select version + 1 into v_ver from shared_documents where id = p_replaces and project_id = p_project;
    if not found then raise exception 'Bản thay thế không thuộc mã đơn này'; end if;
  end if;
  insert into shared_documents(project_id, kind, title, note, bucket, file_path, file_name, size, mime, version, replaces_id,
                               source_table, source_id, shared, shared_by, shared_at)
    values (p_project, p_kind, trim(p_title), p_note, coalesce(p_bucket,'portal-docs'), p_path, p_file_name, coalesce(p_size,0), p_mime,
            v_ver, p_replaces, p_source_table, p_source_id, p_share, case when p_share then auth.uid() end, case when p_share then now() end)
    returning id into v_id;
  return v_id;
end $$;

create or replace function portal_doc_register(p_project uuid, p_kind text, p_title text, p_path text,
  p_file_name text default null, p_size bigint default 0, p_mime text default null, p_note text default null,
  p_replaces uuid default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not has_perm('portal','create') then raise exception 'Không có quyền đưa tài liệu lên cổng khách'; end if;
  if p_kind not in ('drawing','pressure_test','quality_dossier','delivery_record','certificate','photo','other') then
    raise exception 'Loại tài liệu không hợp lệ'; end if;
  -- tệp phải nằm trong thư mục của đúng mã đơn (chống gắn nhầm tệp của đơn khác)
  if split_part(p_path, '/', 1) <> p_project::text then raise exception 'Đường dẫn tệp phải bắt đầu bằng mã nội bộ của đơn'; end if;
  v_id := portal_attach_document(p_project, p_kind, p_title, p_path, p_file_name, p_size, p_mime, p_note, 'portal-docs', null, null, p_replaces, false);
  insert into portal_events(project_id, event, detail) values (p_project, 'doc_added', jsonb_build_object('doc', v_id, 'title', p_title));
  return v_id;
end $$;

create or replace function portal_doc_share(p_doc uuid, p_share boolean, p_request_approval boolean default false) returns void
language plpgsql security definer set search_path = public as $$
declare d shared_documents%rowtype; v_code text;
begin
  if not has_perm('portal','update') then raise exception 'Không có quyền chia sẻ tài liệu'; end if;
  select * into d from shared_documents where id = p_doc for update;
  if not found then raise exception 'Không tìm thấy tài liệu'; end if;
  select code into v_code from projects where id = d.project_id;
  if p_share then
    if p_request_approval and d.kind <> 'drawing' then raise exception 'Chỉ bản vẽ mới yêu cầu khách duyệt'; end if;
    update shared_documents set shared = true, shared_by = auth.uid(), shared_at = coalesce(shared_at, now()),
           approval_status = case when p_request_approval then 'pending' else approval_status end,
           approval_requested_at = case when p_request_approval then now() else approval_requested_at end,
           customer_decided_by = case when p_request_approval then null else customer_decided_by end,
           customer_decided_at = case when p_request_approval then null else customer_decided_at end,
           customer_comment = case when p_request_approval then null else customer_comment end
     where id = p_doc;
    insert into portal_events(project_id, event, detail) values (d.project_id, case when p_request_approval then 'drawing_sent_for_approval' else 'doc_shared' end,
      jsonb_build_object('doc', p_doc, 'title', d.title));
  else
    if d.approval_status = 'approved' and not is_admin() then raise exception 'Bản vẽ khách đã duyệt — chỉ quản trị viên được gỡ chia sẻ'; end if;
    update shared_documents set shared = false, approval_status = 'none', approval_requested_at = null where id = p_doc;
    insert into portal_events(project_id, event, detail) values (d.project_id, 'doc_unshared', jsonb_build_object('doc', p_doc, 'title', d.title));
  end if;
end $$;

create or replace function portal_doc_delete(p_doc uuid) returns void
language plpgsql security definer set search_path = public as $$
declare d shared_documents%rowtype;
begin
  if not has_perm('portal','delete') then raise exception 'Không có quyền xoá tài liệu'; end if;
  select * into d from shared_documents where id = p_doc;
  if not found then return; end if;
  if d.approval_status = 'approved' then raise exception 'Không xoá được bản vẽ khách đã duyệt'; end if;
  delete from shared_documents where id = p_doc;
end $$;

-- ============ NỘI BỘ: lịch giao & trả lời yêu cầu ============
create or replace function portal_delivery_save(p_id uuid, p_project uuid, p_planned date, p_qty numeric, p_status text,
  p_actual date, p_note text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid := coalesce(p_id, gen_random_uuid());
begin
  if not has_perm('portal','update') then raise exception 'Không có quyền sửa lịch giao hàng'; end if;
  if not exists (select 1 from projects where id = p_project) then raise exception 'Không tìm thấy mã đơn'; end if;
  insert into portal_deliveries(id, project_id, planned_date, qty, status, actual_date, note)
    values (v_id, p_project, p_planned, p_qty, coalesce(p_status,'planned'), p_actual, p_note)
  on conflict (id) do update set planned_date = excluded.planned_date, qty = excluded.qty, status = excluded.status,
    actual_date = excluded.actual_date, note = excluded.note
   where portal_deliveries.project_id = p_project;
  return v_id;
end $$;

create or replace function portal_delivery_delete(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not has_perm('portal','update') then raise exception 'Không có quyền'; end if;
  delete from portal_deliveries where id = p_id;
end $$;

create or replace function portal_request_reply(p_request uuid, p_body text, p_status text default 'answered') returns void
language plpgsql security definer set search_path = public as $$
declare r portal_requests%rowtype;
begin
  if not has_perm('portal','update') then raise exception 'Không có quyền trả lời yêu cầu của khách'; end if;
  if p_status not in ('open','answered','closed') then raise exception 'Trạng thái không hợp lệ'; end if;
  select * into r from portal_requests where id = p_request for update;
  if not found then raise exception 'Không tìm thấy yêu cầu'; end if;
  if coalesce(trim(p_body),'') <> '' then
    insert into portal_request_messages(request_id, author_id, from_customer, body) values (p_request, auth.uid(), false, left(trim(p_body), 4000));
  elsif p_status = r.status then raise exception 'Nhập nội dung trả lời';
  end if;
  update portal_requests set status = p_status, updated_at = now() where id = p_request;
  insert into portal_events(project_id, partner_id, event, detail) values (r.project_id, r.partner_id, 'request_replied', jsonb_build_object('request', r.code));
end $$;

-- ============ KHÁCH: các RPC (mọi hàm đều lọc theo my_partner()) ============
create or replace function portal_require_partner() returns uuid
language plpgsql stable security definer set search_path = public as $$
declare v uuid := my_partner();
begin
  if v is null then raise exception 'Tài khoản này không thuộc cổng khách hàng'; end if;
  return v;
end $$;

create or replace function portal_me() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_partner uuid := portal_require_partner();
begin
  return (select jsonb_build_object(
    'user_id', pr.id, 'full_name', pr.full_name, 'email', pr.email,
    'partner', jsonb_build_object('id', c.id, 'code', c.code, 'name', c.name))
   from profiles pr, partners c where pr.id = auth.uid() and c.id = v_partner);
end $$;

-- tiến độ % theo trọng số (giống projects_v)
create or replace function portal_project_pct(p_project uuid) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(round(sum(progress * weight) / nullif(sum(weight), 0))::int, 0) from project_steps where project_id = p_project
$$;

-- Lịch giao = lịch nhập tay của cổng + phiếu giao hàng của module Bán hàng (nếu đã có bảng sales_deliveries)
create or replace function portal_delivery_rows(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare a jsonb; b jsonb := '[]'::jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('id', dl.id, 'source', 'portal', 'planned_date', dl.planned_date, 'qty', dl.qty,
      'status', dl.status, 'actual_date', dl.actual_date, 'note', dl.note) order by dl.planned_date), '[]'::jsonb)
    into a from portal_deliveries dl where dl.project_id = p_project and dl.status <> 'cancelled';
  if to_regclass('public.sales_deliveries') is not null and to_regclass('public.sales_delivery_lines') is not null then
    begin
      execute $q$
        select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'source', 'sales', 'planned_date', d.planned_date,
          'qty', (select sum(l.qty) from sales_delivery_lines l where l.delivery_id = d.id),
          'status', case d.status when 'ready' then 'planned' when 'shipping' then 'shipped' else 'delivered' end,
          'actual_date', d.received_at::date, 'note', null) order by d.planned_date), '[]'::jsonb)
        from sales_deliveries d
        where d.status <> 'cancelled' and d.planned_date is not null
          and (d.project_id = $1 or exists (select 1 from sales_delivery_lines l where l.delivery_id = d.id and l.project_id = $1))
      $q$ into b using p_project;
    exception when others then b := '[]'::jsonb;   -- bảng của module khác đổi cấu trúc: bỏ qua, không làm hỏng cổng
    end;
  end if;
  return coalesce((select jsonb_agg(x order by x->>'planned_date') from jsonb_array_elements(a || b) x), '[]'::jsonb);
end $$;

create or replace function portal_projects() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_partner uuid := portal_require_partner(); v_today date := portal_today();
begin
  return coalesce((select jsonb_agg(x order by x->>'code' desc) from (
    select jsonb_build_object(
      'code', p.code, 'name', p.name, 'product_name', pr.name, 'qty', p.qty, 'delivered_qty', p.delivered_qty,
      'due_date', p.due_date, 'status', p.status, 'status_label', portal_status_label(p.status),
      'progress_pct', portal_project_pct(p.id),
      'current_step', (select s.name from project_steps s where s.project_id = p.id and s.progress < 100 order by s.seq limit 1),
      'overdue', (p.status not in ('done','cancelled') and p.due_date < v_today),
      'owner_name', o.full_name,
      'pending_approvals', (select count(*) from shared_documents d where d.project_id = p.id and d.shared and d.approval_status = 'pending'),
      'open_requests', (select count(*) from portal_requests r where r.project_id = p.id and r.status <> 'closed'),
      'next_delivery', (select min((e->>'planned_date')::date) from jsonb_array_elements(portal_delivery_rows(p.id)) e where e->>'status' in ('planned','shipped') and (e->>'planned_date')::date >= v_today)
    ) x
    from projects p
    left join products pr on pr.id = p.product_id
    left join profiles o on o.id = p.owner_id
    where p.customer_id = v_partner
  ) q), '[]'::jsonb);
end $$;

create or replace function portal_project(p_code text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_partner uuid := portal_require_partner(); p projects%rowtype; v_today date := portal_today(); res jsonb;
begin
  select * into p from projects where upper(code) = upper(trim(p_code)) and customer_id = v_partner;
  if not found then raise exception 'Không tìm thấy đơn hàng'; end if;
  select jsonb_build_object(
    'project', jsonb_build_object(
      'code', p.code, 'name', p.name, 'qty', p.qty, 'delivered_qty', p.delivered_qty, 'due_date', p.due_date,
      'product_name', (select name from products where id = p.product_id),
      'status', p.status, 'status_label', portal_status_label(p.status), 'progress_pct', portal_project_pct(p.id),
      'overdue', (p.status not in ('done','cancelled') and p.due_date < v_today),
      'owner_name', (select full_name from profiles where id = p.owner_id)),
    'steps', coalesce((select jsonb_agg(jsonb_build_object('seq', s.seq, 'name', s.name, 'progress', s.progress,
        'plan_start', s.plan_start, 'plan_end', s.plan_end, 'actual_start', s.actual_start, 'actual_end', s.actual_end,
        'late', (s.progress < 100 and s.plan_end < v_today)) order by s.seq) from project_steps s where s.project_id = p.id), '[]'),
    'documents', coalesce((select jsonb_agg(jsonb_build_object(
        'id', d.id, 'kind', d.kind, 'title', d.title, 'note', d.note, 'bucket', d.bucket, 'path', d.file_path,
        'file_name', d.file_name, 'size', d.size, 'mime', d.mime, 'version', d.version, 'shared_at', d.shared_at,
        'approval_status', d.approval_status, 'approval_requested_at', d.approval_requested_at,
        'decided_at', d.customer_decided_at, 'decided_by', (select full_name from profiles where id = d.customer_decided_by),
        'comment', d.customer_comment) order by d.shared_at desc) from shared_documents d where d.project_id = p.id and d.shared), '[]'),
    'deliveries', portal_delivery_rows(p.id),
    'requests', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'code', r.code, 'kind', r.kind, 'subject', r.subject,
        'status', r.status, 'created_at', r.created_at, 'mine', r.author_id = auth.uid(),
        'messages', coalesce((select jsonb_agg(jsonb_build_object('from_customer', m.from_customer, 'body', m.body, 'at', m.created_at,
            'author', case when m.from_customer then coalesce(a.full_name, 'Khách hàng') else coalesce(a.full_name, 'ALDA') end) order by m.created_at)
            from portal_request_messages m left join profiles a on a.id = m.author_id where m.request_id = r.id), '[]'))
        order by r.created_at desc) from portal_requests r where r.project_id = p.id and r.partner_id = v_partner), '[]')
  ) into res;
  return res;
end $$;

create or replace function portal_submit_request(p_code text, p_kind text, p_subject text, p_body text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_partner uuid := portal_require_partner(); p projects%rowtype; v_id uuid := gen_random_uuid(); v_code text;
        v_subject text := trim(coalesce(p_subject,'')); v_body text := trim(coalesce(p_body,''));
begin
  select * into p from projects where upper(code) = upper(trim(p_code)) and customer_id = v_partner;
  if not found then raise exception 'Không tìm thấy đơn hàng'; end if;
  if v_subject = '' or v_body = '' then raise exception 'Nhập tiêu đề và nội dung yêu cầu'; end if;
  if length(v_subject) > 200 or length(v_body) > 4000 then raise exception 'Nội dung quá dài'; end if;
  if coalesce(p_kind,'question') not in ('question','change','schedule','quality','other') then raise exception 'Loại yêu cầu không hợp lệ'; end if;
  if (select count(*) from portal_requests where author_id = auth.uid() and created_at > now() - interval '1 hour') >= 20 then
    raise exception 'Bạn gửi quá nhiều yêu cầu trong 1 giờ, vui lòng thử lại sau';
  end if;
  insert into portal_requests(id, project_id, partner_id, author_id, kind, subject) values (v_id, p.id, v_partner, auth.uid(), coalesce(p_kind,'question'), v_subject)
    returning code into v_code;
  insert into portal_request_messages(request_id, author_id, from_customer, body) values (v_id, auth.uid(), true, v_body);
  insert into portal_events(project_id, partner_id, event, detail) values (p.id, v_partner, 'request_created', jsonb_build_object('request', v_code, 'subject', v_subject));
  perform portal_notify_staff(p.id, 'Khách gửi yêu cầu · ' || p.code,
    (select name from partners where id = v_partner) || ': ' || v_subject, '/b2b?tab=requests&id=' || v_id);
  return jsonb_build_object('id', v_id, 'code', v_code);
end $$;

create or replace function portal_request_message(p_request uuid, p_body text) returns void
language plpgsql security definer set search_path = public as $$
declare v_partner uuid := portal_require_partner(); r portal_requests%rowtype; v_body text := trim(coalesce(p_body,''));
begin
  select * into r from portal_requests where id = p_request and partner_id = v_partner for update;
  if not found then raise exception 'Không tìm thấy yêu cầu'; end if;
  if v_body = '' or length(v_body) > 4000 then raise exception 'Nội dung không hợp lệ'; end if;
  insert into portal_request_messages(request_id, author_id, from_customer, body) values (p_request, auth.uid(), true, v_body);
  update portal_requests set status = 'open', updated_at = now() where id = p_request;
  insert into portal_events(project_id, partner_id, event, detail) values (r.project_id, v_partner, 'request_message', jsonb_build_object('request', r.code));
  perform portal_notify_staff(r.project_id, 'Khách bổ sung ý kiến · ' || r.code, left(v_body, 160), '/b2b?tab=requests&id=' || p_request);
end $$;

-- Khách duyệt / từ chối bản vẽ (mốc T4) — ghi người duyệt + thời điểm
create or replace function portal_approve_drawing(p_doc uuid, p_approve boolean, p_comment text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_partner uuid := portal_require_partner(); d shared_documents%rowtype; p projects%rowtype;
        v_comment text := nullif(trim(coalesce(p_comment,'')),''); v_today date := portal_today();
begin
  select d2.* into d from shared_documents d2 join projects pj on pj.id = d2.project_id
   where d2.id = p_doc and d2.shared and pj.customer_id = v_partner for update of d2;
  if not found then raise exception 'Không tìm thấy bản vẽ'; end if;
  if d.kind <> 'drawing' then raise exception 'Chỉ bản vẽ mới cần duyệt'; end if;
  if d.approval_status <> 'pending' then raise exception 'Bản vẽ này không ở trạng thái chờ khách duyệt'; end if;
  if not p_approve and v_comment is null then raise exception 'Nhập lý do khi từ chối bản vẽ'; end if;
  select * into p from projects where id = d.project_id;

  update shared_documents set approval_status = case when p_approve then 'approved' else 'rejected' end,
         customer_decided_by = auth.uid(), customer_decided_at = now(), customer_comment = v_comment
   where id = p_doc;

  if p_approve then   -- mốc T4 · Khách duyệt bản vẽ đạt 100%
    update project_steps set progress = 100, actual_start = coalesce(actual_start, v_today), actual_end = coalesce(actual_end, v_today)
     where project_id = d.project_id and name like 'T4%';
  end if;
  insert into portal_events(project_id, partner_id, event, detail)
    values (d.project_id, v_partner, case when p_approve then 'drawing_approved' else 'drawing_rejected' end,
            jsonb_build_object('doc', p_doc, 'title', d.title, 'version', d.version, 'comment', v_comment));
  perform portal_notify_staff(d.project_id,
    case when p_approve then 'Khách đã duyệt bản vẽ · ' else 'Khách từ chối bản vẽ · ' end || p.code,
    d.title || coalesce(' — ' || v_comment, ''), '/b2b?tab=docs&project=' || d.project_id);
  return jsonb_build_object('status', case when p_approve then 'approved' else 'rejected' end);
end $$;

-- ============ Quyền thực thi ============
-- is_customer() cần gọi được ở mọi vai trò DB (policy RESTRICTIVE chạy cả với anon / role cầu nối); chỉ trả về true/false của chính người gọi
revoke all on function is_customer() from public;
grant execute on function is_customer() to public;
do $$
declare f text;
begin
  foreach f in array array[
    'my_partner()','portal_today()','portal_project_owners(uuid)','portal_notify_staff(uuid,text,text,text)',
    'portal_can_read_file(text,text)','portal_status_label(text)','portal_delivery_rows(uuid)','portal_require_partner()','portal_project_pct(uuid)',
    'portal_attach_document(uuid,text,text,text,text,bigint,text,text,text,text,uuid,uuid,boolean)'] loop
    execute format('revoke all on function %s from public, anon', f);
  end loop;
  -- hàm chỉ dành cho code server của module khác
  revoke all on function portal_attach_document(uuid,text,text,text,text,bigint,text,text,text,text,uuid,uuid,boolean) from authenticated;
  revoke all on function portal_notify_staff(uuid,text,text,text) from authenticated;
  revoke all on function portal_project_owners(uuid) from authenticated;
  -- hàm đọc dữ liệu theo mã đơn: chỉ được gọi từ các RPC portal_* (security definer), không cho gọi thẳng với id bất kỳ
  revoke all on function portal_delivery_rows(uuid) from authenticated;
  revoke all on function portal_project_pct(uuid) from authenticated;
  foreach f in array array[
    'portal_invite_customer(uuid,text,text,text)','portal_reset_customer_password(uuid,text)','portal_account_set_active(uuid,boolean)',
    'portal_doc_register(uuid,text,text,text,text,bigint,text,text,uuid)','portal_doc_share(uuid,boolean,boolean)','portal_doc_delete(uuid)',
    'portal_delivery_save(uuid,uuid,date,numeric,text,date,text)','portal_delivery_delete(uuid)','portal_request_reply(uuid,text,text)',
    'portal_me()','portal_projects()','portal_project(text)','portal_submit_request(text,text,text,text)',
    'portal_request_message(uuid,text)','portal_approve_drawing(uuid,boolean,text)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
revoke all on portal_partners_v, portal_projects_v, portal_accounts_v, portal_documents_v, portal_requests_v, portal_deliveries_v, portal_events_v from anon;

-- ============ CHẶN KHÁCH khỏi mọi bảng nội bộ (policy RESTRICTIVE, cộng thêm vào policy hiện có) ============
create or replace function portal_harden_table(p_schema text, p_table text) returns void
language plpgsql as $$
begin
  -- (kiểm pg_policies thay vì "drop policy if exists" để không phát NOTICE cho từng bảng)
  if exists (select 1 from pg_policies where schemaname = p_schema and tablename = p_table and policyname = 'portal_no_customer') then
    execute format('drop policy portal_no_customer on %I.%I', p_schema, p_table);
  end if;
  if exists (select 1 from pg_policies where schemaname = p_schema and tablename = p_table and policyname = 'portal_no_customer_w') then
    execute format('drop policy portal_no_customer_w on %I.%I', p_schema, p_table);
  end if;
  if exists (select 1 from pg_policies where schemaname = p_schema and tablename = p_table and policyname = 'portal_no_customer_u') then
    execute format('drop policy portal_no_customer_u on %I.%I', p_schema, p_table);
  end if;
  if exists (select 1 from pg_policies where schemaname = p_schema and tablename = p_table and policyname = 'portal_no_customer_d') then
    execute format('drop policy portal_no_customer_d on %I.%I', p_schema, p_table);
  end if;
  if p_schema = 'public' and p_table = 'profiles' then
    -- khách chỉ đọc được hồ sơ của chính mình, không sửa gì
    execute 'create policy portal_no_customer on public.profiles as restrictive for select to public using (not (select is_customer()) or id = auth.uid())';
    execute 'create policy portal_no_customer_w on public.profiles as restrictive for insert to public with check (not (select is_customer()))';
    execute 'create policy portal_no_customer_u on public.profiles as restrictive for update to public using (not (select is_customer())) with check (not (select is_customer()))';
    execute 'create policy portal_no_customer_d on public.profiles as restrictive for delete to public using (not (select is_customer()))';
  else
    execute format('create policy portal_no_customer on %I.%I as restrictive for all to public using (not (select is_customer())) with check (not (select is_customer()))', p_schema, p_table);
  end if;
end $$;

-- Gắn lại cho mọi bảng public. Chạy lại được: select portal_harden();
create or replace function portal_harden() returns int
language plpgsql as $$
declare r record; n int := 0;
begin
  for r in select c.relname from pg_class c join pg_namespace s on s.oid = c.relnamespace
            where s.nspname = 'public' and c.relkind in ('r','p') and not c.relispartition loop
    perform portal_harden_table('public', r.relname); n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function portal_harden_table(text,text), portal_harden() from public, anon, authenticated;

-- Bảng do module khác tạo SAU migration này cũng tự được gắn (bắt sự kiện CREATE TABLE)
create or replace function portal_on_create_table() returns event_trigger
language plpgsql as $$
declare r record;
begin
  for r in select * from pg_event_trigger_ddl_commands() where command_tag in ('CREATE TABLE','CREATE TABLE AS','SELECT INTO') loop
    begin
      if r.schema_name = 'public' and (select relkind in ('r','p') from pg_class where oid = r.objid) then
        perform portal_harden_table('public', (select relname from pg_class where oid = r.objid));
      end if;
    exception when others then raise warning 'portal_harden: %', sqlerrm;
    end;
  end loop;
end $$;

do $$
begin
  drop event trigger if exists portal_harden_new_tables;
  create event trigger portal_harden_new_tables on ddl_command_end
    when tag in ('CREATE TABLE','CREATE TABLE AS','SELECT INTO') execute function portal_on_create_table();
exception when others then
  raise warning 'Không tạo được event trigger portal_harden_new_tables (%): sau khi áp mọi migration hãy chạy: select portal_harden();', sqlerrm;
end $$;

select portal_harden();
