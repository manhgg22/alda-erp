-- 0050 — Bản vẽ kỹ thuật: hồ sơ bản vẽ, phiên bản (Rev A, B, C…), duyệt, chia sẻ khách (cổng B2B),
-- sinh bản vẽ chi tiết từ thông số bằng OmniCAD (bridge chạy Python, kết quả DXF lưu trong DB).
-- Gắn được với mã đơn (project), thành phẩm, BOM, vật tư.

insert into outbox_entities(entity, module, note) values ('drawing_gen', 'engineering', 'Sinh DXF bằng OmniCAD') on conflict do nothing;

create table if not exists drawings (
  id uuid primary key default gen_random_uuid(),
  code text unique,                                         -- BV-2612-0001
  title text not null,
  kind text not null default 'part' check (kind in ('assembly','part','detail','layout','pid','other')),
  project_id uuid references projects(id) on delete set null,
  product_id uuid references products(id) on delete set null,
  bom_id uuid references bom(id) on delete set null,
  material_id uuid references materials(id) on delete set null,
  status text not null default 'draft' check (status in ('draft','active','obsolete')),
  current_rev_id uuid,
  note text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
drop trigger if exists trg_code on drawings;
create trigger trg_code before insert on drawings for each row execute function set_doc_code('BV');
create index if not exists drawings_project_idx on drawings(project_id);
create index if not exists drawings_product_idx on drawings(product_id);

create table if not exists drawing_revisions (
  id uuid primary key default gen_random_uuid(),
  drawing_id uuid not null references drawings(id) on delete cascade,
  rev text not null,                                        -- A, B, C…
  seq int not null,
  status text not null default 'draft' check (status in ('generating','failed','draft','pending','approved','rejected','obsolete')),
  source text not null default 'upload' check (source in ('upload','omnicad')),
  file_name text,
  file_type text,                                           -- dxf, pdf, png, jpg, svg, dwg
  storage_path text,                                        -- bucket drawings (file tải lên)
  content text,                                             -- DXF sinh bởi OmniCAD
  size_bytes bigint,
  params jsonb,                                             -- thông số đầu vào OmniCAD
  audit jsonb,                                              -- kết quả kiểm tra của OmniCAD
  customer_visible boolean not null default false,
  change_note text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  submitted_by uuid, submitted_at timestamptz,
  approved_by uuid, approved_at timestamptz,
  reject_reason text,
  erp_error text,
  unique (drawing_id, rev)
);
alter table drawings drop constraint if exists drawings_current_rev_fk;
alter table drawings add constraint drawings_current_rev_fk foreign key (current_rev_id) references drawing_revisions(id) on delete set null;

-- Quyền: module drawings (con của engineering). Ai thấy dự án/sản xuất thì xem được bản vẽ đã duyệt.
insert into role_permissions(role_id, module, action, allowed)
select r, 'drawings', a, true from (values
  ('engineer','view'),('engineer','create'),('engineer','update'),
  ('production','view'),('qc','view'),('sales','view'),('purchasing','view'),('warehouse','view'),('accountant','view')
) v(r, a) where exists (select 1 from roles where id = v.r)
on conflict do nothing;

alter table drawings enable row level security;
alter table drawing_revisions enable row level security;
revoke insert, update, delete on drawings, drawing_revisions from authenticated;
drop policy if exists drawings_read on drawings;
create policy drawings_read on drawings for select to authenticated using (has_perm('drawings', 'view'));
-- Người chỉ có quyền xem: chỉ thấy bản đã duyệt. Kỹ thuật thấy cả nháp.
drop policy if exists drawing_revs_read on drawing_revisions;
create policy drawing_revs_read on drawing_revisions for select to authenticated
  using (has_perm('drawings', 'view') and (status in ('approved','obsolete') or has_perm('drawings', 'create')));

-- File tải lên: bucket riêng, đường dẫn <drawing_id>/<rev_id>/<tên file>
insert into storage.buckets(id, name, public) values ('drawings', 'drawings', false) on conflict (id) do nothing;
drop policy if exists drawings_storage_read on storage.objects;
create policy drawings_storage_read on storage.objects for select to authenticated using (
  bucket_id = 'drawings' and exists (select 1 from drawing_revisions r where r.storage_path = storage.objects.name
    and has_perm('drawings', 'view') and (r.status in ('approved','obsolete') or has_perm('drawings', 'create'))));
drop policy if exists drawings_storage_insert on storage.objects;
create policy drawings_storage_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'drawings' and has_perm('drawings', 'create')
  and exists (select 1 from drawing_revisions r where r.storage_path = storage.objects.name and r.status = 'draft' and r.created_by = auth.uid()));
drop policy if exists drawings_storage_delete on storage.objects;
create policy drawings_storage_delete on storage.objects for delete to authenticated using (
  bucket_id = 'drawings' and has_perm('drawings', 'create')
  and exists (select 1 from drawing_revisions r where r.storage_path = storage.objects.name and r.status in ('draft','rejected')));

create or replace function drawings_guard(p_action text) returns void language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not has_perm('drawings', p_action) then raise exception 'Không có quyền Bản vẽ (%)', p_action; end if;
end $$;

create or replace function drawing_next_rev(p_drawing uuid) returns table(rev text, seq int) language sql stable set search_path = public as $$
  select case when n <= 26 then chr(64 + n) else 'R' || n end, n
    from (select coalesce(max(seq), 0) + 1 n from drawing_revisions where drawing_id = p_drawing) x;
$$;

-- Tạo / sửa hồ sơ bản vẽ
create or replace function drawing_save(p_id uuid, p_head jsonb) returns drawings
language plpgsql security definer set search_path = public as $$
declare d drawings;
begin
  perform drawings_guard(case when p_id is null then 'create' else 'update' end);
  if coalesce(trim(p_head->>'title'), '') = '' then raise exception 'Nhập tên bản vẽ'; end if;
  if p_id is null then
    insert into drawings(title, kind, project_id, product_id, bom_id, material_id, note)
    values (trim(p_head->>'title'), coalesce(nullif(p_head->>'kind', ''), 'part'), nullif(p_head->>'project_id', '')::uuid,
            nullif(p_head->>'product_id', '')::uuid, nullif(p_head->>'bom_id', '')::uuid, nullif(p_head->>'material_id', '')::uuid, p_head->>'note')
    returning * into d;
  else
    update drawings set title = trim(p_head->>'title'), kind = coalesce(nullif(p_head->>'kind', ''), kind),
      project_id = nullif(p_head->>'project_id', '')::uuid, product_id = nullif(p_head->>'product_id', '')::uuid,
      bom_id = nullif(p_head->>'bom_id', '')::uuid, material_id = nullif(p_head->>'material_id', '')::uuid,
      note = p_head->>'note', updated_at = now()
    where id = p_id returning * into d;
    if not found then raise exception 'Không thấy bản vẽ'; end if;
  end if;
  return d;
end $$;

-- Thêm phiên bản bằng file tải lên: trả về đường dẫn để web upload vào bucket drawings
create or replace function drawing_rev_upload(p_drawing uuid, p_file_name text, p_size bigint, p_note text) returns drawing_revisions
language plpgsql security definer set search_path = public as $$
declare r drawing_revisions; nr record; ext text; rid uuid := gen_random_uuid();
begin
  perform drawings_guard('create');
  if not exists (select 1 from drawings where id = p_drawing and status <> 'obsolete') then raise exception 'Bản vẽ không tồn tại hoặc đã hết hiệu lực'; end if;
  ext := lower(regexp_replace(coalesce(p_file_name, ''), '^.*\.', ''));
  if ext not in ('dxf','pdf','png','jpg','jpeg','svg','dwg','webp') then raise exception 'Chỉ nhận DXF, PDF, DWG, PNG, JPG, SVG'; end if;
  if coalesce(p_size, 0) > 50 * 1024 * 1024 then raise exception 'File quá 50 MB'; end if;
  if exists (select 1 from drawing_revisions where drawing_id = p_drawing and status in ('draft','pending','generating')) then
    raise exception 'Đang có một phiên bản nháp/chờ duyệt — xử lý xong rồi mới thêm phiên bản mới'; end if;
  select * into nr from drawing_next_rev(p_drawing);
  insert into drawing_revisions(id, drawing_id, rev, seq, source, file_name, file_type, storage_path, size_bytes, change_note)
  values (rid, p_drawing, nr.rev, nr.seq, 'upload', p_file_name, case when ext = 'jpeg' then 'jpg' else ext end,
          p_drawing || '/' || rid || '/' || regexp_replace(p_file_name, '[^A-Za-z0-9._-]', '_', 'g'), p_size, p_note)
  returning * into r;
  return r;
end $$;

-- Sinh phiên bản bằng OmniCAD từ thông số (mặt bích có cổ / trục bậc)
create or replace function drawing_generate(p_drawing uuid, p_params jsonb, p_note text) returns drawing_revisions
language plpgsql security definer set search_path = public as $$
declare r drawing_revisions; nr record; d drawings; k text := p_params->>'kind';
begin
  perform drawings_guard('create');
  select * into d from drawings where id = p_drawing and status <> 'obsolete';
  if not found then raise exception 'Bản vẽ không tồn tại hoặc đã hết hiệu lực'; end if;
  if k not in ('boss_flange','stepped_shaft') then raise exception 'OmniCAD hiện chỉ sinh được mặt bích có cổ hoặc trục bậc'; end if;
  if k = 'boss_flange' then
    if coalesce((p_params->>'diameter')::numeric, 0) <= coalesce((p_params->>'boss_diameter')::numeric, 0)
       or coalesce((p_params->>'boss_diameter')::numeric, 0) <= coalesce((p_params->>'bore')::numeric, 0)
       or coalesce((p_params->>'bore')::numeric, 0) <= 0 then
      raise exception 'Thông số sai: phải có Đường kính ngoài > Đường kính cổ > Lỗ trong > 0'; end if;
    if coalesce((p_params#>>'{bolts,pcd}')::numeric, 0) <= coalesce((p_params->>'boss_diameter')::numeric, 0)
       or coalesce((p_params#>>'{bolts,pcd}')::numeric, 0) + coalesce((p_params#>>'{bolts,diameter}')::numeric, 0) >= (p_params->>'diameter')::numeric then
      raise exception 'Vòng lỗ bulông (PCD) phải nằm giữa cổ và mép ngoài'; end if;
    -- OmniCAD yêu cầu góc lệch vòng bulông; mặc định 0 nếu web không gửi
    if (p_params ? 'bolts') and not (p_params->'bolts' ? 'phase_degrees') then
      p_params := jsonb_set(p_params, '{bolts,phase_degrees}', '0'::jsonb); end if;
  end if;
  if exists (select 1 from drawing_revisions where drawing_id = p_drawing and status in ('draft','pending','generating')) then
    raise exception 'Đang có một phiên bản nháp/chờ duyệt — xử lý xong rồi mới thêm phiên bản mới'; end if;
  select * into nr from drawing_next_rev(p_drawing);
  insert into drawing_revisions(drawing_id, rev, seq, status, source, file_name, file_type, params, change_note)
  values (p_drawing, nr.rev, nr.seq, 'generating', 'omnicad', d.code || '-' || nr.rev || '.dxf', 'dxf',
          p_params || jsonb_build_object('title', d.title, 'drawing_id', d.code || ' Rev ' || nr.rev, 'units', 'mm', 'source', 'ALDA ' || d.code), p_note)
  returning * into r;
  perform erp_enqueue('drawing_gen', r.id);
  return r;
end $$;

-- submit | approve | reject | delete | share | unshare | obsolete | retry
create or replace function drawing_rev_action(p_rev uuid, p_action text, p_reason text default null) returns drawing_revisions
language plpgsql security definer set search_path = public as $$
declare r drawing_revisions; d drawings;
begin
  select * into r from drawing_revisions where id = p_rev for update;
  if not found then raise exception 'Không thấy phiên bản'; end if;
  select * into d from drawings where id = r.drawing_id for update;
  if p_action = 'submit' then
    perform drawings_guard('create');
    if r.status not in ('draft','rejected') then raise exception 'Chỉ gửi duyệt được bản nháp'; end if;
    if r.storage_path is null and r.content is null then raise exception 'Phiên bản chưa có file'; end if;
    update drawing_revisions set status = 'pending', submitted_by = auth.uid(), submitted_at = now(), reject_reason = null where id = p_rev returning * into r;
    perform notify(p.id, 'Bản vẽ chờ duyệt', d.code || ' Rev ' || r.rev || ' · ' || d.title, '/engineering/drawings?id=' || d.id)
      from profiles p where p.active and (p.role_id = 'admin' or exists (select 1 from role_permissions x where x.role_id = p.role_id
        and x.module in ('drawings','engineering') and x.action = 'approve' and x.allowed));
  elsif p_action in ('approve','reject') then
    if not (has_perm('drawings', 'approve') or has_perm('engineering', 'approve')) then raise exception 'Không có quyền duyệt bản vẽ'; end if;
    if r.status <> 'pending' then raise exception 'Phiên bản không ở trạng thái chờ duyệt'; end if;
    if r.submitted_by = auth.uid() and my_role() <> 'admin' then raise exception 'Không tự duyệt bản vẽ mình gửi'; end if;
    if p_action = 'reject' and coalesce(trim(p_reason), '') = '' then raise exception 'Nhập lý do từ chối'; end if;
    if p_action = 'approve' then
      update drawing_revisions set status = 'obsolete' where drawing_id = r.drawing_id and status = 'approved' and id <> p_rev;
      update drawing_revisions set status = 'approved', approved_by = auth.uid(), approved_at = now() where id = p_rev returning * into r;
      update drawings set current_rev_id = p_rev, status = 'active', updated_at = now() where id = r.drawing_id;
    else
      update drawing_revisions set status = 'rejected', reject_reason = p_reason where id = p_rev returning * into r;
    end if;
    if r.submitted_by is not null then
      perform notify(r.submitted_by, case when p_action = 'approve' then 'Bản vẽ đã duyệt' else 'Bản vẽ bị từ chối' end,
        d.code || ' Rev ' || r.rev || coalesce(' — ' || p_reason, ''), '/engineering/drawings?id=' || d.id);
    end if;
  elsif p_action = 'delete' then
    perform drawings_guard('create');
    if r.status not in ('draft','rejected','failed') then raise exception 'Chỉ xoá được bản nháp, bị từ chối hoặc lỗi'; end if;
    delete from drawing_revisions where id = p_rev;
    return r;
  elsif p_action in ('share','unshare') then
    if not (has_perm('drawings', 'approve') or has_perm('engineering', 'approve') or has_perm('sales', 'update')) then
      raise exception 'Không có quyền chia sẻ bản vẽ cho khách'; end if;
    if p_action = 'share' and r.status <> 'approved' then raise exception 'Chỉ chia sẻ cho khách bản vẽ đã duyệt'; end if;
    if p_action = 'share' and d.project_id is null then raise exception 'Bản vẽ chưa gắn mã đơn nên không biết chia sẻ cho khách nào'; end if;
    update drawing_revisions set customer_visible = (p_action = 'share') where id = p_rev returning * into r;
  elsif p_action = 'obsolete' then
    if not (has_perm('drawings', 'approve') or has_perm('engineering', 'approve')) then raise exception 'Không có quyền'; end if;
    update drawings set status = 'obsolete', updated_at = now() where id = r.drawing_id;
    update drawing_revisions set status = 'obsolete', customer_visible = false where drawing_id = r.drawing_id and status = 'approved';
    select * into r from drawing_revisions where id = p_rev;
  elsif p_action = 'retry' then
    perform drawings_guard('create');
    if r.status <> 'failed' or r.source <> 'omnicad' then raise exception 'Chỉ chạy lại bản sinh tự động bị lỗi'; end if;
    update drawing_revisions set status = 'generating', erp_error = null where id = p_rev returning * into r;
    perform erp_enqueue('drawing_gen', r.id);
  else
    raise exception 'Thao tác không hợp lệ: %', p_action;
  end if;
  return r;
end $$;

-- Nội dung DXF sinh tự động (không lưu file trong bucket)
create or replace function drawing_content(p_rev uuid) returns text language sql stable security definer set search_path = public as $$
  select r.content from drawing_revisions r
   where r.id = p_rev and has_perm('drawings', 'view') and (r.status in ('approved','obsolete') or has_perm('drawings', 'create'));
$$;

create or replace view drawings_v with (security_invoker = true) as
  select d.*, pr.code as project_code, pr.name as project_name, p.code as product_code, p.name as product_name,
         b.version as bom_version, m.code as material_code,
         cr.rev as current_rev, cr.file_type as current_file_type, cr.customer_visible as current_shared,
         (select count(*) from drawing_revisions x where x.drawing_id = d.id) as rev_count,
         (select x.status from drawing_revisions x where x.drawing_id = d.id order by seq desc limit 1) as latest_status
    from drawings d
    left join projects pr on pr.id = d.project_id
    left join products p on p.id = d.product_id
    left join bom b on b.id = d.bom_id
    left join materials m on m.id = d.material_id
    left join drawing_revisions cr on cr.id = d.current_rev_id;
grant select on drawings_v to authenticated;

-- ---------- bridge ----------
create or replace function bridge_drawing_payload(p_id uuid) returns jsonb language plpgsql security definer set search_path = public as $$
declare r drawing_revisions;
begin
  perform bridge_guard();
  select * into r from drawing_revisions where id = p_id;
  if not found then return null; end if;
  return jsonb_build_object('id', r.id, 'status', r.status, 'params', r.params);
end $$;

create or replace function bridge_drawing_generated(p_outbox bigint, p_id uuid, p_content text, p_audit jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform bridge_guard();
  update drawing_revisions set status = 'draft', content = p_content, size_bytes = octet_length(p_content), audit = p_audit, erp_error = null
   where id = p_id and status = 'generating';
  perform bridge_done(p_outbox);
end $$;

create or replace function bridge_on_failed_drawing_gen(p_id uuid, p_error text) returns void
language plpgsql security definer set search_path = public as $$
begin
  update drawing_revisions set status = 'failed', erp_error = p_error where id = p_id and status = 'generating';
end $$;

revoke all on function bridge_drawing_payload(uuid), bridge_drawing_generated(bigint, uuid, text, jsonb), bridge_on_failed_drawing_gen(uuid, text)
  from public, anon, authenticated;
revoke all on function drawings_guard(text), drawing_next_rev(uuid) from public, anon;
