-- 0049 — HẠNG MỤC 6 (phần QC): mẫu kiểm tra, phiếu kiểm tra, không phù hợp (NCR), cổng chặn nhập kho thành phẩm,
--         hồ sơ chất lượng theo mã đơn, đồng bộ Quality Inspection sang ERPNext.
--
--  Mẫu kiểm (qc_templates + qc_template_params)  →  Phiếu kiểm (qc_inspections + qc_inspection_results + qc_files)
--    nháp → ĐÃ CHỐT (không sửa; sai thì "lập phiếu thay thế")  →  bridge tạo Quality Inspection Template + Quality Inspection (submit)
--  Phiếu KHÔNG ĐẠT tự mở NCR (qc_ncrs) + gắn project_issues; NCR đóng khi có phiếu kiểm lại đạt / loại bỏ có biên bản / nhân nhượng được duyệt.
--  Cổng chặn: trigger BEFORE INSERT trên wo_completions — chưa có phiếu kiểm CUỐI CÙNG (thử áp) đạt đủ số lượng thì không nhập kho thành phẩm.
--  Giá/tiền: chi phí NCR nằm bảng riêng qc_ncr_costs (chỉ người có prices:view). Không có view/RPC QC nào trả giá.

-- ============ Phân quyền ============
-- module qc: view / create / update / approve.  qc.final: lập + sửa phiếu đầu vào / cuối cùng (Sản xuất chỉ làm phiếu trong quá trình).
-- qc.cost: nhập chi phí NCR (kèm prices:view).
insert into role_permissions(role_id, module, action, allowed) values
  ('qc','qc','view',true), ('qc','qc','create',true), ('qc','qc','update',true), ('qc','qc','approve',true), ('qc','qc','delete',false),
  ('qc','qc.final','create',true), ('qc','qc.final','update',true), ('qc','qc.cost','update',false),
  ('production','qc','view',true), ('production','qc','create',true), ('production','qc','update',true), ('production','qc','approve',false),
  ('production','qc.final','create',false), ('production','qc.final','update',false), ('production','qc.cost','update',false),
  ('engineer','qc','view',true), ('sales','qc','view',true), ('purchasing','qc','view',true), ('warehouse','qc','view',true),
  ('accountant','qc','view',true), ('accountant','qc.cost','update',true)
on conflict do nothing;

-- ============ Mẫu kiểm tra ============
create table if not exists qc_templates (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  name text not null,
  kind text not null check (kind in ('incoming','in_process','final')),   -- đầu vào / trong quá trình / cuối cùng
  method text,                                                            -- hydro, pneumatic, VT, PT, UT, RT, dimension, material
  gate boolean not null default false,                                    -- phiếu cuối cùng đạt của mẫu này mở cổng nhập kho thành phẩm
  note text,
  active boolean not null default true,
  erp_name text, erp_error text, erp_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (not gate or kind = 'final')
);
create table if not exists qc_template_params (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references qc_templates(id) on delete cascade,
  seq int not null,
  name text not null,
  kind text not null check (kind in ('numeric','pass_fail','text')),
  unit text,
  min_value numeric, max_value numeric,
  required boolean not null default true,
  limits_editable boolean not null default false,       -- giới hạn phụ thuộc từng sản phẩm (vd áp suất thử) → QC nhập khi lập phiếu
  hint text,
  unique (template_id, seq),
  check (min_value is null or max_value is null or min_value <= max_value)
);

-- ============ Phiếu kiểm tra ============
create table if not exists qc_inspections (
  id uuid primary key default gen_random_uuid(),
  code text unique,                                     -- PKT-2612-0001
  template_id uuid not null references qc_templates(id),
  kind text not null check (kind in ('incoming','in_process','final')),
  target_type text not null check (target_type in ('doc_line','job_card','work_order','weld')),
  project_id uuid references projects(id),              -- mã đơn DA-YYYY-NNNN (có khi xác định được)
  doc_line_id uuid references stock_doc_lines(id),      -- dòng phiếu nhập kho (kiểm đầu vào)
  job_card_id uuid references job_cards(id),            -- công đoạn (Job Card)
  work_order_id uuid references work_orders(id),        -- lệnh sản xuất
  weld_id uuid references welds(id),                    -- mối hàn
  material_id uuid references materials(id),
  heat_no text,
  qty numeric not null default 1 check (qty > 0),       -- số sản phẩm / số lượng phiếu này bao phủ
  status text not null default 'draft' check (status in ('draft','final')),
  result text not null default 'pending' check (result in ('pending','pass','fail')),
  inspector_id uuid default auth.uid() references profiles(id),     -- người kiểm
  finalized_by uuid references profiles(id), finalized_at timestamptz,
  retest_of_id uuid references qc_inspections(id),      -- phiếu kiểm lại sau khi sửa (của phiếu không đạt)
  replaces_id uuid references qc_inspections(id),       -- phiếu thay thế phiếu đã chốt bị sai
  superseded_by uuid references qc_inspections(id),
  note text,
  erp_name text, erp_status text, erp_error text, erp_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (case target_type when 'doc_line' then doc_line_id is not null when 'job_card' then job_card_id is not null
                          when 'work_order' then work_order_id is not null else weld_id is not null end)
);
drop trigger if exists trg_code on qc_inspections;
create trigger trg_code before insert on qc_inspections for each row execute function set_doc_code('PKT');
create index if not exists qc_insp_project_idx on qc_inspections(project_id);
create index if not exists qc_insp_wo_idx on qc_inspections(work_order_id) where work_order_id is not null;
create index if not exists qc_insp_line_idx on qc_inspections(doc_line_id) where doc_line_id is not null;
create index if not exists qc_insp_weld_idx on qc_inspections(weld_id) where weld_id is not null;
create index if not exists qc_insp_status_idx on qc_inspections(status, kind);

create table if not exists qc_inspection_results (                     -- bản chụp thông số mẫu lúc lập phiếu + kết quả đo
  id uuid primary key default gen_random_uuid(),
  inspection_id uuid not null references qc_inspections(id) on delete cascade,
  param_id uuid references qc_template_params(id) on delete set null,
  seq int not null,
  name text not null,
  kind text not null check (kind in ('numeric','pass_fail','text')),
  unit text,
  min_value numeric, max_value numeric,
  required boolean not null default true,
  limits_editable boolean not null default false,
  hint text,
  value_num numeric, value_bool boolean, value_text text,
  passed boolean,                                       -- null = không chấm điểm / chưa nhập
  note text,
  unique (inspection_id, seq)
);

create table if not exists qc_files (                                  -- ảnh / file đính kèm (Supabase Storage, bucket qc-files)
  id uuid primary key default gen_random_uuid(),
  inspection_id uuid not null references qc_inspections(id) on delete cascade,
  name text not null,
  path text not null unique,
  size bigint not null default 0,
  uploaded_by uuid not null default auth.uid() references profiles(id),
  created_at timestamptz not null default now()
);

-- ============ Không phù hợp (NCR) ============
create table if not exists qc_ncrs (
  id uuid primary key default gen_random_uuid(),
  code text unique,                                     -- NCR-2612-0001
  project_id uuid references projects(id),
  work_order_id uuid references work_orders(id),
  inspection_id uuid references qc_inspections(id),     -- phiếu không đạt đầu tiên
  last_inspection_id uuid references qc_inspections(id),-- phiếu kiểm lại mới nhất
  title text not null,
  description text not null,                            -- mô tả lỗi
  cause text,                                           -- nguyên nhân
  disposition text check (disposition in ('rework','scrap','concession')),  -- sửa lại / loại bỏ / chấp nhận nhân nhượng
  disposition_note text,
  status text not null default 'open' check (status in ('open','in_progress','pending_approval','closed','cancelled')),
  issue_id uuid references project_issues(id) on delete set null,
  assignee_id uuid references profiles(id),
  opened_by uuid default auth.uid() references profiles(id),
  concession_by uuid references profiles(id), concession_at timestamptz, concession_note text,
  closed_by uuid references profiles(id), closed_at timestamptz, close_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
drop trigger if exists trg_code on qc_ncrs;
create trigger trg_code before insert on qc_ncrs for each row execute function set_doc_code('NCR');
create unique index if not exists qc_ncr_one_per_inspection on qc_ncrs(inspection_id) where inspection_id is not null;
create index if not exists qc_ncr_project_idx on qc_ncrs(project_id);
create index if not exists qc_ncr_status_idx on qc_ncrs(status);

create table if not exists qc_ncr_costs (                              -- chi phí phát sinh: tách bảng để QC không thấy tiền
  ncr_id uuid primary key references qc_ncrs(id) on delete cascade,
  cost numeric not null default 0 check (cost >= 0),
  updated_by uuid default auth.uid() references profiles(id),
  updated_at timestamptz not null default now()
);

-- ============ Đã chốt thì không sửa ============
create or replace function qc_inspection_guard() returns trigger language plpgsql as $$
declare keep text[] := array['erp_name','erp_status','erp_error','erp_synced_at','superseded_by','updated_at'];
begin
  if tg_op = 'DELETE' then
    if old.status = 'final' then raise exception 'Phiếu kiểm % đã chốt, không xoá được — lập phiếu thay thế', old.code; end if;
    return old;
  end if;
  if old.status = 'final' and (to_jsonb(new) - keep) is distinct from (to_jsonb(old) - keep) then
    raise exception 'Phiếu kiểm % đã chốt, không sửa được — sai thì lập phiếu thay thế', old.code;
  end if;
  return new;
end $$;
drop trigger if exists qc_inspection_guard on qc_inspections;
create trigger qc_inspection_guard before update or delete on qc_inspections for each row execute function qc_inspection_guard();

create or replace function qc_child_guard() returns trigger language plpgsql as $$
declare s text; iid uuid;
begin
  if tg_op = 'DELETE' then iid := old.inspection_id; else iid := new.inspection_id; end if;
  select status into s from qc_inspections where id = iid;
  if s = 'final' then raise exception 'Phiếu kiểm đã chốt, không sửa được kết quả / tệp đính kèm'; end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
drop trigger if exists qc_results_guard on qc_inspection_results;
create trigger qc_results_guard before insert or update or delete on qc_inspection_results for each row execute function qc_child_guard();
drop trigger if exists qc_files_guard on qc_files;
create trigger qc_files_guard before insert or update or delete on qc_files for each row execute function qc_child_guard();

-- ============ RLS: chỉ đọc, ghi qua RPC ============
alter table qc_templates enable row level security;
alter table qc_template_params enable row level security;
alter table qc_inspections enable row level security;
alter table qc_inspection_results enable row level security;
alter table qc_files enable row level security;
alter table qc_ncrs enable row level security;
alter table qc_ncr_costs enable row level security;
revoke all on qc_templates, qc_template_params, qc_inspections, qc_inspection_results, qc_files, qc_ncrs, qc_ncr_costs from anon, authenticated;
grant select on qc_templates, qc_template_params, qc_inspections, qc_inspection_results, qc_files, qc_ncrs, qc_ncr_costs to authenticated;
drop policy if exists qc_templates_read on qc_templates;
create policy qc_templates_read on qc_templates for select to authenticated using (has_perm('qc','view'));
drop policy if exists qc_params_read on qc_template_params;
create policy qc_params_read on qc_template_params for select to authenticated using (has_perm('qc','view'));
drop policy if exists qc_insp_read on qc_inspections;
create policy qc_insp_read on qc_inspections for select to authenticated using (has_perm('qc','view'));
drop policy if exists qc_results_read on qc_inspection_results;
create policy qc_results_read on qc_inspection_results for select to authenticated using (has_perm('qc','view'));
drop policy if exists qc_files_read on qc_files;
create policy qc_files_read on qc_files for select to authenticated using (has_perm('qc','view'));
drop policy if exists qc_ncr_read on qc_ncrs;
create policy qc_ncr_read on qc_ncrs for select to authenticated using (has_perm('qc','view'));
drop policy if exists qc_ncr_cost_read on qc_ncr_costs;
create policy qc_ncr_cost_read on qc_ncr_costs for select to authenticated using (has_perm('qc','view') and has_perm('prices','view'));

-- Storage: ảnh thử áp, chứng chỉ… (đường dẫn <user>/<inspection>/<tên file>)
insert into storage.buckets(id, name, public) values ('qc-files', 'qc-files', false) on conflict (id) do nothing;
drop policy if exists qc_storage_read on storage.objects;
create policy qc_storage_read on storage.objects for select to authenticated using (bucket_id = 'qc-files' and has_perm('qc','view')
  and (split_part(name, '/', 1) = auth.uid()::text or exists (select 1 from qc_files f where f.path = name)));
drop policy if exists qc_storage_insert on storage.objects;
create policy qc_storage_insert on storage.objects for insert to authenticated with check (bucket_id = 'qc-files'
  and (has_perm('qc','create') or has_perm('qc','update')) and split_part(name, '/', 1) = auth.uid()::text);
drop policy if exists qc_storage_delete on storage.objects;
create policy qc_storage_delete on storage.objects for delete to authenticated using (bucket_id = 'qc-files'
  and split_part(name, '/', 1) = auth.uid()::text and not exists (select 1 from qc_files f where f.path = name));

-- ============ Hàm tiện ích nội bộ ============
create or replace function qc_guard(p_action text) returns void language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not has_perm('qc', p_action) then raise exception 'Không có quyền QC (%)', p_action; end if;
end $$;

-- Số sản phẩm đã có phiếu kiểm CUỐI CÙNG (mẫu mở cổng) ĐẠT, chưa bị thay thế
create or replace function qc_gate_passed(p_wo uuid) returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(i.qty), 0) from qc_inspections i join qc_templates t on t.id = i.template_id
  where i.work_order_id = p_wo and i.kind = 'final' and i.status = 'final' and i.result = 'pass' and i.superseded_by is null and t.gate;
$$;

-- Chấm điểm từng thông số và cả phiếu: pass / fail / pending (thiếu số liệu bắt buộc)
create or replace function qc_score(p_id uuid) returns text language plpgsql security definer set search_path = public as $$
declare bad int; miss int; nolimit int;
begin
  update qc_inspection_results r set passed = case
      when r.kind = 'numeric' and r.value_num is not null and (r.min_value is not null or r.max_value is not null)
        then (r.min_value is null or r.value_num >= r.min_value) and (r.max_value is null or r.value_num <= r.max_value)
      when r.kind = 'pass_fail' then r.value_bool
      else null end
    where r.inspection_id = p_id;
  select count(*) filter (where passed is false),
         count(*) filter (where required and case kind when 'numeric' then value_num is null when 'pass_fail' then value_bool is null
                                                       else nullif(btrim(coalesce(value_text, '')), '') is null end),
         count(*) filter (where required and limits_editable and kind = 'numeric' and min_value is null and max_value is null)
    into bad, miss, nolimit from qc_inspection_results where inspection_id = p_id;
  return case when bad > 0 then 'fail' when miss > 0 or nolimit > 0 then 'pending' else 'pass' end;
end $$;

create or replace function qc_result_text(r qc_inspection_results) returns text language sql immutable as $$
  select r.name || ': ' || case r.kind when 'pass_fail' then case when r.value_bool then 'đạt' else 'không đạt' end
      when 'numeric' then coalesce(trim_scale(r.value_num)::text, '—') || coalesce(' ' || r.unit, '')
        || case when r.min_value is not null or r.max_value is not null then ' (yêu cầu ' ||
              case when r.min_value is not null and r.max_value is not null then trim_scale(r.min_value)::text || '–' || trim_scale(r.max_value)::text
                   when r.min_value is not null then '≥ ' || trim_scale(r.min_value)::text else '≤ ' || trim_scale(r.max_value)::text end || ')' else '' end
      else coalesce(r.value_text, '—') end;
$$;

create or replace function qc_notify_approvers(p_title text, p_body text, p_link text) returns void language sql security definer set search_path = public as $$
  select notify(p.id, p_title, p_body, p_link) from profiles p
  where p.active and (p.role_id = 'admin' or exists (select 1 from role_permissions r
        where r.role_id = p.role_id and r.module = 'qc' and r.action = 'approve' and r.allowed));
$$;

-- ============ Mẫu kiểm: lưu (QC trưởng) ============
create or replace function qc_template_save(p_id uuid, p_head jsonb, p_params jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare id_ uuid := coalesce(p_id, gen_random_uuid()); x jsonb; n int := 0; k text;
begin
  perform qc_guard('approve');
  if jsonb_array_length(coalesce(p_params, '[]')) = 0 then raise exception 'Mẫu kiểm tra phải có ít nhất 1 thông số'; end if;
  k := p_head->>'kind';
  insert into qc_templates(id, code, name, kind, method, gate, note, active)
  values (id_, upper(btrim(p_head->>'code')), btrim(p_head->>'name'), k, nullif(p_head->>'method',''),
          coalesce((p_head->>'gate')::boolean, false), nullif(p_head->>'note',''), coalesce((p_head->>'active')::boolean, true))
  on conflict (id) do update set code = excluded.code, name = excluded.name, method = excluded.method, gate = excluded.gate,
    note = excluded.note, active = excluded.active, updated_at = now();
  if p_id is not null and (select kind from qc_templates where id = id_) <> k then raise exception 'Không đổi loại của mẫu đã tạo'; end if;
  delete from qc_template_params where template_id = id_;
  for x in select value from jsonb_array_elements(p_params) loop
    n := n + 1;
    insert into qc_template_params(template_id, seq, name, kind, unit, min_value, max_value, required, limits_editable, hint)
    values (id_, n, btrim(x->>'name'), x->>'kind', nullif(x->>'unit',''), nullif(x->>'min_value','')::numeric, nullif(x->>'max_value','')::numeric,
            coalesce((x->>'required')::boolean, true), coalesce((x->>'limits_editable')::boolean, false), nullif(x->>'hint',''));
  end loop;
  perform erp_enqueue('qc_template', id_);
  return id_;
end $$;

-- ============ Phiếu kiểm: chi tiết (một lần gọi cho màn hình / bản in) ============
create or replace function qc_inspection_get(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  perform qc_guard('view');
  select jsonb_build_object(
    'id', i.id, 'code', i.code, 'kind', i.kind, 'status', i.status, 'result', i.result, 'qty', i.qty, 'heat_no', i.heat_no, 'note', i.note,
    'target_type', i.target_type, 'created_at', i.created_at, 'finalized_at', i.finalized_at,
    'template', jsonb_build_object('id', t.id, 'code', t.code, 'name', t.name, 'method', t.method, 'gate', t.gate, 'kind', t.kind),
    'project', (select jsonb_build_object('id', p.id, 'code', p.code, 'name', p.name, 'qty', p.qty) from projects p where p.id = i.project_id),
    'work_order', (select jsonb_build_object('id', w.id, 'code', w.code, 'qty', w.qty, 'status', w.status, 'product_code', pr.code, 'product_name', pr.name,
                     'gate_passed', qc_gate_passed(w.id))
                   from work_orders w join products pr on pr.id = w.product_id where w.id = i.work_order_id),
    'job_card', (select jsonb_build_object('id', j.id, 'operation', j.operation, 'workstation', j.workstation, 'completed_qty', j.completed_qty)
                 from job_cards j where j.id = i.job_card_id),
    'weld', (select jsonb_build_object('id', wd.id, 'code', wd.code, 'result', wd.result, 'welder', wl.full_name, 'wps', ws.code)
             from welds wd left join welders wl on wl.id = wd.welder_id left join wps ws on ws.id = wd.wps_id where wd.id = i.weld_id),
    'stock_line', (select jsonb_build_object('id', l.id, 'doc_no', d.doc_no, 'doc_id', d.id, 'qty', l.qty, 'heat_no', l.heat_no, 'lot_no', l.lot_no)
                   from stock_doc_lines l join stock_docs d on d.id = l.doc_id where l.id = i.doc_line_id),
    'material', (select jsonb_build_object('id', m.id, 'code', m.code, 'name', m.name, 'unit', u.code)
                 from materials m left join units u on u.id = m.unit_id where m.id = i.material_id),
    'inspector', (select jsonb_build_object('id', p.id, 'name', p.full_name) from profiles p where p.id = i.inspector_id),
    'finalized_by', (select jsonb_build_object('id', p.id, 'name', p.full_name) from profiles p where p.id = i.finalized_by),
    'retest_of', (select jsonb_build_object('id', q.id, 'code', q.code) from qc_inspections q where q.id = i.retest_of_id),
    'replaces', (select jsonb_build_object('id', q.id, 'code', q.code) from qc_inspections q where q.id = i.replaces_id),
    'superseded_by', (select jsonb_build_object('id', q.id, 'code', q.code) from qc_inspections q where q.id = i.superseded_by),
    'ncr', (select jsonb_build_object('id', n.id, 'code', n.code, 'status', n.status) from qc_ncrs n where n.inspection_id = i.id or n.last_inspection_id = i.id order by n.created_at desc limit 1),
    'erp', jsonb_build_object('name', i.erp_name, 'status', i.erp_status, 'error', i.erp_error, 'synced_at', i.erp_synced_at),
    'results', coalesce((select jsonb_agg(to_jsonb(x) - 'inspection_id' order by x.seq) from qc_inspection_results x where x.inspection_id = i.id), '[]'),
    'files', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'path', f.path, 'size', f.size, 'created_at', f.created_at) order by f.created_at)
                       from qc_files f where f.inspection_id = i.id), '[]')
  ) into r
  from qc_inspections i join qc_templates t on t.id = i.template_id where i.id = p_id;
  if r is null then raise exception 'Không thấy phiếu kiểm'; end if;
  return r;
end $$;

-- ============ Phiếu kiểm: lập / sửa nháp ============
-- p_head: template_id, (một trong) doc_line_id | job_card_id | work_order_id | weld_id, qty, heat_no, note, retest_of_id, replaces_id
-- p_results: [{seq, value_num, value_bool, value_text, note, min_value, max_value}]  (min/max chỉ nhận với thông số limits_editable)
create or replace function qc_inspection_save(p_id uuid, p_head jsonb, p_results jsonb default '[]') returns jsonb
language plpgsql security definer set search_path = public as $$
declare i qc_inspections; t qc_templates; id_ uuid := coalesce(p_id, gen_random_uuid()); x jsonb; ntarget int;
  ln stock_doc_lines; dc stock_docs; jc job_cards; wo work_orders; wd welds; prev qc_inspections;
  ttype text; proj uuid; woid uuid; mat uuid; heat text; qty_ numeric; maxq numeric;
begin
  select * into i from qc_inspections where id = p_id for update;
  if found then
    perform qc_guard('update');
    if i.status <> 'draft' then raise exception 'Phiếu % đã chốt — không sửa được. Sai thì lập phiếu thay thế.', i.code; end if;
    if i.kind in ('incoming','final') and not has_perm('qc.final','update') then raise exception 'Vai trò của bạn chỉ sửa được phiếu kiểm trong quá trình'; end if;
    update qc_inspections set qty = coalesce(nullif(p_head->>'qty','')::numeric, qty),
      heat_no = case when p_head ? 'heat_no' then nullif(btrim(p_head->>'heat_no'), '') else heat_no end,
      note = case when p_head ? 'note' then nullif(btrim(p_head->>'note'), '') else note end, updated_at = now() where id = id_;
    if (select qty from qc_inspections where id = id_) <= 0 then raise exception 'Số lượng phải > 0'; end if;
  else
    perform qc_guard('create');
    select * into t from qc_templates where id = nullif(p_head->>'template_id','')::uuid and active;
    if not found then raise exception 'Chưa chọn mẫu kiểm tra (hoặc mẫu đã ngừng dùng)'; end if;
    if t.kind in ('incoming','final') and not has_perm('qc.final','create') then raise exception 'Vai trò của bạn chỉ lập phiếu kiểm trong quá trình'; end if;
    ntarget := num_nonnulls(nullif(p_head->>'doc_line_id',''), nullif(p_head->>'job_card_id',''), nullif(p_head->>'work_order_id',''), nullif(p_head->>'weld_id',''));
    if ntarget <> 1 then raise exception 'Chọn đúng MỘT đối tượng kiểm: dòng phiếu nhập kho, công đoạn, lệnh sản xuất hoặc mối hàn'; end if;
    heat := nullif(btrim(p_head->>'heat_no'), '');
    qty_ := nullif(p_head->>'qty','')::numeric;
    if t.kind = 'incoming' then
      select l.* into ln from stock_doc_lines l where l.id = nullif(p_head->>'doc_line_id','')::uuid;
      if ln.id is null then raise exception 'Kiểm đầu vào phải chọn một dòng phiếu nhập kho'; end if;
      select * into dc from stock_docs where id = ln.doc_id;
      if dc.doc_type <> 'receipt' or dc.status = 'cancelled' then raise exception 'Chỉ kiểm đầu vào cho phiếu nhập kho còn hiệu lực'; end if;
      ttype := 'doc_line'; proj := dc.project_id; mat := ln.material_id; heat := coalesce(heat, ln.heat_no, ln.lot_no);
      qty_ := coalesce(qty_, ln.qty); maxq := ln.qty;
    elsif t.kind = 'final' then
      select * into wo from work_orders where id = nullif(p_head->>'work_order_id','')::uuid;
      if wo.id is null then raise exception 'Kiểm cuối cùng phải chọn lệnh sản xuất'; end if;
      if wo.status not in ('released','in_process','completed') then raise exception 'Lệnh % chưa phát hành / đã huỷ — không lập phiếu kiểm cuối', wo.code; end if;
      ttype := 'work_order'; woid := wo.id; proj := wo.project_id; qty_ := coalesce(qty_, 1); maxq := wo.qty;
    else
      if nullif(p_head->>'job_card_id','') is not null then
        select * into jc from job_cards where id = (p_head->>'job_card_id')::uuid;
        if jc.id is null then raise exception 'Không thấy công đoạn'; end if;
        select * into wo from work_orders where id = jc.work_order_id;
        ttype := 'job_card'; woid := wo.id; proj := wo.project_id; maxq := jc.for_qty;
      elsif nullif(p_head->>'weld_id','') is not null then
        select * into wd from welds where id = (p_head->>'weld_id')::uuid;
        if wd.id is null then raise exception 'Không thấy mối hàn'; end if;
        ttype := 'weld'; proj := wd.project_id; maxq := 1;
      elsif nullif(p_head->>'work_order_id','') is not null then
        select * into wo from work_orders where id = (p_head->>'work_order_id')::uuid;
        if wo.id is null then raise exception 'Không thấy lệnh sản xuất'; end if;
        ttype := 'work_order'; woid := wo.id; proj := wo.project_id; maxq := wo.qty;
      else raise exception 'Kiểm trong quá trình: chọn công đoạn, mối hàn hoặc lệnh sản xuất';
      end if;
      qty_ := coalesce(qty_, 1);
    end if;
    if t.method in ('VT','PT','UT','RT') and ttype <> 'weld' then raise exception 'Mẫu kiểm mối hàn (%) phải gắn vào một mối hàn', t.method; end if;
    if qty_ <= 0 then raise exception 'Số lượng phải > 0'; end if;
    if maxq is not null and qty_ > maxq then raise exception 'Số lượng kiểm (%) vượt số lượng của đối tượng (%)', qty_, maxq; end if;
    -- Phiếu kiểm lại phải là của một phiếu KHÔNG ĐẠT đã chốt, cùng đối tượng
    if nullif(p_head->>'retest_of_id','') is not null then
      select * into prev from qc_inspections where id = (p_head->>'retest_of_id')::uuid;
      if prev.id is null or prev.status <> 'final' or prev.result <> 'fail' or prev.superseded_by is not null then
        raise exception 'Chỉ lập phiếu kiểm lại cho phiếu KHÔNG ĐẠT đã chốt'; end if;
      if prev.target_type <> ttype or prev.doc_line_id is distinct from nullif(p_head->>'doc_line_id','')::uuid
         or prev.job_card_id is distinct from nullif(p_head->>'job_card_id','')::uuid or prev.weld_id is distinct from nullif(p_head->>'weld_id','')::uuid
         or (ttype = 'work_order' and prev.work_order_id is distinct from woid) or prev.kind <> t.kind then
        raise exception 'Phiếu kiểm lại phải cùng đối tượng với phiếu không đạt'; end if;
    end if;
    if nullif(p_head->>'replaces_id','') is not null then
      select * into prev from qc_inspections where id = (p_head->>'replaces_id')::uuid;
      if prev.id is null or prev.status <> 'final' or prev.superseded_by is not null then raise exception 'Chỉ thay thế được phiếu đã chốt chưa bị thay'; end if;
    end if;
    insert into qc_inspections(id, template_id, kind, target_type, project_id, doc_line_id, job_card_id, work_order_id, weld_id, material_id, heat_no, qty, note,
                               retest_of_id, replaces_id)
    values (id_, t.id, t.kind, ttype, proj, nullif(p_head->>'doc_line_id','')::uuid, nullif(p_head->>'job_card_id','')::uuid, woid,
            nullif(p_head->>'weld_id','')::uuid, mat, heat, qty_, nullif(btrim(p_head->>'note'), ''),
            nullif(p_head->>'retest_of_id','')::uuid, nullif(p_head->>'replaces_id','')::uuid);
    insert into qc_inspection_results(inspection_id, param_id, seq, name, kind, unit, min_value, max_value, required, limits_editable, hint)
    select id_, p.id, p.seq, p.name, p.kind, p.unit, p.min_value, p.max_value, p.required, p.limits_editable, p.hint
    from qc_template_params p where p.template_id = t.id order by p.seq;
  end if;
  -- Điền kết quả (khoá theo seq)
  for x in select value from jsonb_array_elements(coalesce(p_results, '[]')) loop
    update qc_inspection_results r set
      value_num = case when x ? 'value_num' then nullif(x->>'value_num','')::numeric else r.value_num end,
      value_bool = case when x ? 'value_bool' then nullif(x->>'value_bool','')::boolean else r.value_bool end,
      value_text = case when x ? 'value_text' then nullif(btrim(x->>'value_text'), '') else r.value_text end,
      note = case when x ? 'note' then nullif(btrim(x->>'note'), '') else r.note end,
      min_value = case when r.limits_editable and x ? 'min_value' then nullif(x->>'min_value','')::numeric else r.min_value end,
      max_value = case when r.limits_editable and x ? 'max_value' then nullif(x->>'max_value','')::numeric else r.max_value end
    where r.inspection_id = id_ and r.seq = (x->>'seq')::int;
  end loop;
  if exists (select 1 from qc_inspection_results where inspection_id = id_ and min_value is not null and max_value is not null and min_value > max_value) then
    raise exception 'Giới hạn dưới không được lớn hơn giới hạn trên';
  end if;
  update qc_inspections set result = qc_score(id_), updated_at = now() where id = id_;
  return qc_inspection_get(id_);
end $$;

create or replace function qc_inspection_delete_draft(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare i qc_inspections;
begin
  perform qc_guard('update');
  select * into i from qc_inspections where id = p_id for update;
  if not found then raise exception 'Không thấy phiếu kiểm'; end if;
  if i.status <> 'draft' then raise exception 'Phiếu đã chốt, không xoá được'; end if;
  delete from qc_inspections where id = p_id;
end $$;

-- ============ Phiếu kiểm: file đính kèm (chỉ khi còn nháp) ============
create or replace function qc_file_add(p_inspection uuid, p_name text, p_path text, p_size bigint) returns uuid
language plpgsql security definer set search_path = public as $$
declare i qc_inspections; id_ uuid;
begin
  perform qc_guard('update');
  select * into i from qc_inspections where id = p_inspection for update;
  if not found then raise exception 'Không thấy phiếu kiểm'; end if;
  if i.status <> 'draft' then raise exception 'Phiếu đã chốt, không thêm được tệp'; end if;
  if split_part(p_path, '/', 1) <> auth.uid()::text then raise exception 'Đường dẫn tệp không hợp lệ'; end if;
  if not exists (select 1 from storage.objects where bucket_id = 'qc-files' and name = p_path) then raise exception 'Tệp chưa được tải lên'; end if;
  insert into qc_files(inspection_id, name, path, size) values (p_inspection, left(p_name, 200), p_path, coalesce(p_size, 0)) returning id into id_;
  return id_;
end $$;

create or replace function qc_file_remove(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform qc_guard('update');
  delete from qc_files where id = p_id;   -- trigger qc_child_guard chặn nếu phiếu đã chốt
end $$;

-- ============ Mở NCR cho phiếu không đạt (nội bộ) ============
create or replace function qc_open_ncr(p_insp uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare i qc_inspections; t qc_templates; id_ uuid; issue_ uuid; d text; ttl text; ncode text;
begin
  select * into i from qc_inspections where id = p_insp;
  select * into t from qc_templates where id = i.template_id;
  select string_agg(qc_result_text(r), '; ' order by r.seq) into d from qc_inspection_results r where r.inspection_id = p_insp and r.passed is false;
  -- Phiếu kiểm lại vẫn không đạt: nối vào NCR đang xử lý, không mở NCR mới
  select id into id_ from qc_ncrs where status in ('open','in_progress','pending_approval')
     and (inspection_id = i.retest_of_id or last_inspection_id = i.retest_of_id) limit 1;
  if id_ is not null then
    update qc_ncrs set last_inspection_id = i.id, description = description || E'\n[Kiểm lại ' || i.code || ' vẫn không đạt] ' || coalesce(d, ''), updated_at = now() where id = id_;
    perform qc_notify_approvers('Kiểm lại vẫn không đạt', i.code || ' · ' || t.name, '/qc?tab=ncr&ncr=' || id_);
    return id_;
  end if;
  ttl := t.name || ' không đạt (' || i.code || ')';
  if i.project_id is not null then
    insert into project_issues(project_id, title, kind, severity, status, reported_by)
    values (i.project_id, left('NCR · ' || ttl, 200), 'defect', case when i.kind = 'final' then 'high' else 'medium' end, 'open', auth.uid())
    returning id into issue_;
  end if;
  insert into qc_ncrs(project_id, work_order_id, inspection_id, last_inspection_id, title, description, issue_id, opened_by)
  values (i.project_id, i.work_order_id, i.id, i.id, ttl, coalesce('Không đạt: ' || d, 'Phiếu kiểm không đạt'), issue_, auth.uid())
  returning id, code into id_, ncode;
  if issue_ is not null then update project_issues set title = left('NCR ' || ncode || ' · ' || ttl, 200) where id = issue_; end if;
  perform qc_notify_approvers('Phiếu kiểm KHÔNG ĐẠT — mở NCR ' || ncode, ttl, '/qc?tab=ncr&ncr=' || id_);
  return id_;
end $$;

-- ============ Phiếu kiểm: chốt ============
create or replace function qc_inspection_finalize(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare i qc_inspections; t qc_templates; res text; lack text; unlimited text; wmethod text; ncr uuid;
begin
  perform qc_guard('approve');
  select * into i from qc_inspections where id = p_id for update;
  if not found then raise exception 'Không thấy phiếu kiểm'; end if;
  if i.status = 'final' then raise exception 'Phiếu % đã chốt', i.code; end if;
  select * into t from qc_templates where id = i.template_id;
  res := qc_score(p_id);
  if res = 'pending' then
    select string_agg(name, ', ' order by seq) into lack from qc_inspection_results where inspection_id = p_id and required
       and case kind when 'numeric' then value_num is null when 'pass_fail' then value_bool is null else nullif(btrim(coalesce(value_text, '')), '') is null end;
    select string_agg(name, ', ' order by seq) into unlimited from qc_inspection_results where inspection_id = p_id and required and limits_editable
       and kind = 'numeric' and min_value is null and max_value is null;
    raise exception 'Chưa chốt được — %', concat_ws('; ', case when lack is not null then 'thiếu số liệu bắt buộc: ' || lack end,
      case when unlimited is not null then 'chưa nhập giới hạn yêu cầu cho: ' || unlimited end);
  end if;
  update qc_inspections set status = 'final', result = res, finalized_by = auth.uid(), finalized_at = now(),
         inspector_id = coalesce(inspector_id, auth.uid()), updated_at = now() where id = p_id;
  if i.replaces_id is not null then
    update qc_inspections set superseded_by = p_id, updated_at = now() where id = i.replaces_id and superseded_by is null;
  end if;
  -- Mối hàn: ghi kết quả kiểm vào sổ mối hàn (chỉ "đạt" khi không còn phiếu không đạt chưa xử lý)
  if i.weld_id is not null then
    wmethod := case when t.method in ('VT','PT','UT','RT') then t.method else null end;
    update welds set inspection_method = coalesce(wmethod, inspection_method), inspector_id = auth.uid(), inspected_at = now(),
      result = case when res = 'fail' then 'fail'
                    when exists (select 1 from qc_inspections f where f.weld_id = i.weld_id and f.status = 'final' and f.result = 'fail' and f.superseded_by is null
                                   and f.id <> p_id and not exists (select 1 from qc_inspections r where r.retest_of_id = f.id and r.status = 'final'
                                                                      and r.result = 'pass' and r.superseded_by is null)) then result
                    else 'pass' end
    where id = i.weld_id;
  end if;
  if res = 'fail' then ncr := qc_open_ncr(p_id);
  elsif i.retest_of_id is not null then
    update qc_ncrs set last_inspection_id = p_id, updated_at = now()
      where status in ('open','in_progress','pending_approval') and (inspection_id = i.retest_of_id or last_inspection_id = i.retest_of_id);
  end if;
  perform erp_enqueue('qc_inspection', p_id);     -- bridge: Quality Inspection (submit)
  return qc_inspection_get(p_id);
end $$;

-- Lập phiếu THAY THẾ cho phiếu đã chốt bị sai (sao chép số liệu để sửa; phiếu cũ bị thay khi phiếu mới được chốt)
create or replace function qc_inspection_replace(p_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare i qc_inspections; nid uuid := gen_random_uuid();
begin
  perform qc_guard('create');
  select * into i from qc_inspections where id = p_id for update;
  if not found then raise exception 'Không thấy phiếu kiểm'; end if;
  if i.status <> 'final' or i.superseded_by is not null then raise exception 'Chỉ thay thế được phiếu đã chốt chưa bị thay'; end if;
  if i.kind in ('incoming','final') and not has_perm('qc.final','create') then raise exception 'Vai trò của bạn chỉ lập phiếu kiểm trong quá trình'; end if;
  if exists (select 1 from qc_inspections where replaces_id = p_id and status = 'draft') then raise exception 'Đã có phiếu thay thế đang soạn'; end if;
  insert into qc_inspections(id, template_id, kind, target_type, project_id, doc_line_id, job_card_id, work_order_id, weld_id, material_id, heat_no, qty, note, replaces_id)
  values (nid, i.template_id, i.kind, i.target_type, i.project_id, i.doc_line_id, i.job_card_id, i.work_order_id, i.weld_id, i.material_id, i.heat_no, i.qty,
          'Thay thế ' || i.code, p_id);
  insert into qc_inspection_results(inspection_id, param_id, seq, name, kind, unit, min_value, max_value, required, limits_editable, hint, value_num, value_bool, value_text, note)
  select nid, param_id, seq, name, kind, unit, min_value, max_value, required, limits_editable, hint, value_num, value_bool, value_text, note
  from qc_inspection_results where inspection_id = p_id;
  update qc_inspections set result = qc_score(nid) where id = nid;
  return nid;
end $$;

-- Đồng bộ ERPNext lỗi → thử lại
create or replace function qc_sync_retry(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare i qc_inspections;
begin
  perform qc_guard('update');
  select * into i from qc_inspections where id = p_id for update;
  if not found then raise exception 'Không thấy phiếu kiểm'; end if;
  if i.status <> 'final' then raise exception 'Phiếu chưa chốt'; end if;
  if i.erp_name is not null then raise exception 'Phiếu đã đồng bộ ERPNext'; end if;
  update qc_inspections set erp_error = null where id = p_id;
  perform erp_enqueue('qc_inspection', p_id);
end $$;

-- ============ NCR ============
-- p_head: description, cause, disposition (rework|scrap|concession|null), disposition_note, assignee_id, project_id, work_order_id, title
create or replace function qc_ncr_save(p_id uuid, p_head jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare n qc_ncrs; id_ uuid := coalesce(p_id, gen_random_uuid()); disp text; st text; wid uuid; issue_ uuid;
begin
  select * into n from qc_ncrs where id = p_id for update;
  if found then
    perform qc_guard('update');
    if n.status in ('closed','cancelled') then raise exception 'NCR % đã đóng', n.code; end if;
    disp := case when p_head ? 'disposition' then nullif(p_head->>'disposition','') else n.disposition end;
    if disp is distinct from n.disposition and n.concession_by is not null then
      update qc_ncrs set concession_by = null, concession_at = null, concession_note = null where id = id_;
    end if;
    st := case when disp is null then 'open' when disp = 'concession' then 'pending_approval' else 'in_progress' end;
    if disp = 'concession' and n.disposition = 'concession' and n.concession_by is not null then st := 'in_progress'; end if;
    update qc_ncrs set
      description = coalesce(nullif(btrim(p_head->>'description'), ''), description),
      cause = case when p_head ? 'cause' then nullif(btrim(p_head->>'cause'), '') else cause end,
      disposition = disp,
      disposition_note = case when p_head ? 'disposition_note' then nullif(btrim(p_head->>'disposition_note'), '') else disposition_note end,
      assignee_id = case when p_head ? 'assignee_id' then nullif(p_head->>'assignee_id','')::uuid else assignee_id end,
      status = st, updated_at = now() where id = id_;
    if disp = 'concession' and st = 'pending_approval' and n.disposition is distinct from 'concession' then
      perform qc_notify_approvers('NCR chờ duyệt nhân nhượng', n.code || ' · ' || n.title, '/qc?tab=ncr&ncr=' || id_);
    end if;
    if disp = 'rework' then   -- mối hàn chờ sửa
      select weld_id into wid from qc_inspections where id = n.inspection_id;
      if wid is not null then update welds set result = 'repair' where id = wid and result = 'fail'; end if;
    end if;
  else
    perform qc_guard('create');
    if nullif(btrim(p_head->>'description'), '') is null then raise exception 'Cần mô tả lỗi'; end if;
    insert into qc_ncrs(id, project_id, work_order_id, title, description, cause, assignee_id)
    values (id_, nullif(p_head->>'project_id','')::uuid, nullif(p_head->>'work_order_id','')::uuid,
            coalesce(nullif(btrim(p_head->>'title'), ''), left(btrim(p_head->>'description'), 80)), btrim(p_head->>'description'),
            nullif(btrim(p_head->>'cause'), ''), nullif(p_head->>'assignee_id','')::uuid);
    select * into n from qc_ncrs where id = id_;
    if n.project_id is not null then
      insert into project_issues(project_id, title, kind, severity, status, reported_by)
      values (n.project_id, left('NCR ' || n.code || ' · ' || n.title, 200), 'defect', 'medium', 'open', auth.uid()) returning id into issue_;
      update qc_ncrs set issue_id = issue_ where id = id_;
    end if;
  end if;
  return (select to_jsonb(q) from qc_ncrs q where id = id_);
end $$;

create or replace function qc_ncr_action(p_id uuid, p_action text, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare n qc_ncrs; ok boolean;
begin
  select * into n from qc_ncrs where id = p_id for update;
  if not found then raise exception 'Không thấy NCR'; end if;
  if p_action = 'approve_concession' then
    perform qc_guard('approve');
    if n.status <> 'pending_approval' then raise exception 'NCR không ở trạng thái chờ duyệt nhân nhượng'; end if;
    update qc_ncrs set status = 'in_progress', concession_by = auth.uid(), concession_at = now(), concession_note = nullif(btrim(p_note), ''), updated_at = now() where id = p_id;
  elsif p_action = 'reject_concession' then
    perform qc_guard('approve');
    if n.status <> 'pending_approval' then raise exception 'NCR không ở trạng thái chờ duyệt nhân nhượng'; end if;
    if nullif(btrim(p_note), '') is null then raise exception 'Cần ghi lý do không chấp nhận nhân nhượng'; end if;
    update qc_ncrs set status = 'open', disposition = null, disposition_note = coalesce(disposition_note || E'\n', '') || 'Không chấp nhận nhân nhượng: ' || btrim(p_note), updated_at = now() where id = p_id;
  elsif p_action = 'close' then
    perform qc_guard('update');
    if n.status not in ('in_progress') then raise exception 'Chỉ đóng được NCR đang xử lý (đã chọn hướng xử lý%)',
      case when n.status = 'pending_approval' then ' và được duyệt nhân nhượng' else '' end; end if;
    if nullif(btrim(coalesce(n.cause, '')), '') is null then raise exception 'Cần ghi nguyên nhân trước khi đóng NCR'; end if;
    if n.disposition = 'rework' then
      if n.inspection_id is not null then
        select exists (select 1 from qc_inspections q where q.id = n.last_inspection_id and q.status = 'final' and q.result = 'pass'
                         and q.superseded_by is null and q.id is distinct from n.inspection_id) into ok;
        if not ok then raise exception 'Chưa có phiếu kiểm lại ĐẠT sau khi sửa — lập phiếu kiểm lại rồi mới đóng NCR'; end if;
      elsif nullif(btrim(p_note), '') is null then raise exception 'Ghi rõ kết quả sửa lại khi đóng NCR';
      end if;
    elsif n.disposition = 'scrap' then
      if nullif(btrim(p_note), '') is null then raise exception 'Ghi số lượng / biên bản loại bỏ khi đóng NCR'; end if;
    elsif n.disposition = 'concession' then
      if n.concession_by is null then raise exception 'Nhân nhượng chưa được người có thẩm quyền duyệt'; end if;
    end if;
    update qc_ncrs set status = 'closed', closed_by = auth.uid(), closed_at = now(), close_note = nullif(btrim(p_note), ''), updated_at = now() where id = p_id;
    update project_issues set status = 'resolved', resolved_at = now() where id = n.issue_id;
  elsif p_action = 'cancel' then
    perform qc_guard('approve');
    if n.status in ('closed','cancelled') then raise exception 'NCR đã đóng'; end if;
    if nullif(btrim(p_note), '') is null then raise exception 'Cần ghi lý do huỷ NCR'; end if;
    update qc_ncrs set status = 'cancelled', closed_by = auth.uid(), closed_at = now(), close_note = btrim(p_note), updated_at = now() where id = p_id;
    update project_issues set status = 'closed', resolved_at = now() where id = n.issue_id;
  else raise exception 'Thao tác không hợp lệ: %', p_action;
  end if;
  return (select to_jsonb(q) from qc_ncrs q where id = p_id);
end $$;

-- Chi phí phát sinh của NCR: chỉ người có quyền xem giá + quyền qc.cost
create or replace function qc_ncr_set_cost(p_id uuid, p_cost numeric) returns void
language plpgsql security definer set search_path = public as $$
declare n qc_ncrs;
begin
  if auth.uid() is null or not has_perm('prices','view') or not has_perm('qc.cost','update') or not has_perm('qc','view') then
    raise exception 'Không có quyền nhập chi phí NCR';
  end if;
  select * into n from qc_ncrs where id = p_id;
  if not found then raise exception 'Không thấy NCR'; end if;
  if coalesce(p_cost, -1) < 0 then raise exception 'Chi phí phải ≥ 0'; end if;
  insert into qc_ncr_costs(ncr_id, cost) values (p_id, p_cost)
  on conflict (ncr_id) do update set cost = excluded.cost, updated_by = auth.uid(), updated_at = now();
  -- Cố ý KHÔNG chép sang project_issues.cost: bảng đó đọc được bởi role không có prices:view (QC, Sản xuất)
end $$;

-- ============ CỔNG CHẶN: nhập kho thành phẩm ============
create or replace function qc_gate_wo_completion() returns trigger language plpgsql security definer set search_path = public as $$
declare w work_orders; need numeric; got numeric;
begin
  select * into w from work_orders where id = new.work_order_id;
  need := greatest(w.produced_qty, coalesce((select sum(qty) from wo_completions where work_order_id = w.id and status = 'posted'), 0)) + new.qty;
  got := qc_gate_passed(w.id);
  if got < need then
    raise exception 'Chưa có phiếu kiểm CUỐI CÙNG (thử áp) đạt đủ số lượng cho lệnh %: nhập kho đến % sản phẩm cần đủ phiếu đạt, hiện mới đạt %. QC lập và chốt phiếu thử áp trước.',
      w.code, need, got;
  end if;
  return new;
end $$;
drop trigger if exists qc_gate on wo_completions;
create trigger qc_gate before insert on wo_completions for each row execute function qc_gate_wo_completion();

-- ============ Danh sách cho màn hình (không có giá) ============
create or replace view qc_inspections_v as
select i.id, i.code, i.kind, i.status, i.result, i.qty, i.heat_no, i.target_type, i.created_at, i.finalized_at, i.superseded_by, i.retest_of_id, i.replaces_id,
  i.project_id, i.work_order_id, i.weld_id, i.doc_line_id, i.job_card_id,
  i.erp_name, i.erp_status, i.erp_error,
  t.code as template_code, t.name as template_name, t.method, t.gate,
  pr.code as project_code, pr.name as project_name, w.code as wo_code, jc.operation as job_operation, wd.code as weld_code,
  d.doc_no as stock_doc_no, m.code as material_code, m.name as material_name,
  ip.full_name as inspector_name, fp.full_name as finalized_by_name,
  (select count(*) from qc_inspection_results r where r.inspection_id = i.id and r.passed is false) as fail_count,
  (select n.code from qc_ncrs n where n.inspection_id = i.id or n.last_inspection_id = i.id order by n.created_at desc limit 1) as ncr_code,
  (select n.status from qc_ncrs n where n.inspection_id = i.id or n.last_inspection_id = i.id order by n.created_at desc limit 1) as ncr_status
from qc_inspections i
join qc_templates t on t.id = i.template_id
left join projects pr on pr.id = i.project_id
left join work_orders w on w.id = i.work_order_id
left join job_cards jc on jc.id = i.job_card_id
left join welds wd on wd.id = i.weld_id
left join stock_doc_lines l on l.id = i.doc_line_id
left join stock_docs d on d.id = l.doc_id
left join materials m on m.id = i.material_id
left join profiles ip on ip.id = i.inspector_id
left join profiles fp on fp.id = i.finalized_by
where has_perm('qc', 'view');

create or replace view qc_ncrs_v as
select n.id, n.code, n.title, n.description, n.cause, n.disposition, n.disposition_note, n.status, n.project_id, n.work_order_id, n.inspection_id, n.last_inspection_id,
  n.issue_id, n.assignee_id, n.created_at, n.updated_at, n.closed_at, n.close_note, n.concession_at, n.concession_note,
  pr.code as project_code, pr.name as project_name, w.code as wo_code, i.code as inspection_code, li.code as last_inspection_code, li.result as last_result,
  op.full_name as opened_by_name, ap.full_name as assignee_name, cb.full_name as closed_by_name, cc.full_name as concession_by_name
from qc_ncrs n
left join projects pr on pr.id = n.project_id
left join work_orders w on w.id = n.work_order_id
left join qc_inspections i on i.id = n.inspection_id
left join qc_inspections li on li.id = n.last_inspection_id
left join profiles op on op.id = n.opened_by
left join profiles ap on ap.id = n.assignee_id
left join profiles cb on cb.id = n.closed_by
left join profiles cc on cc.id = n.concession_by
where has_perm('qc', 'view');

revoke all on qc_inspections_v, qc_ncrs_v from anon, public;
grant select on qc_inspections_v, qc_ncrs_v to authenticated;

-- ============ Việc chờ kiểm ============
create or replace function qc_pending() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform qc_guard('view');
  return jsonb_build_object(
    -- 1) Công đoạn "Vệ sinh & thử áp" đã báo xong nhưng chưa đủ phiếu thử áp đạt
    'pressure', coalesce((select jsonb_agg(row_to_json(x) order by x.completed_at nulls last) from (
        select w.id as work_order_id, w.code as wo_code, pr.code as project_code, p.code as product_code, p.name as product_name, w.qty,
               jc.id as job_card_id, jc.operation, jc.completed_qty as done_qty, jc.completed_at, qc_gate_passed(w.id) as passed_qty,
               (select count(*) from qc_inspections q where q.work_order_id = w.id and q.kind = 'final' and q.status = 'draft') as drafts,
               (select count(*) from qc_ncrs n where n.work_order_id = w.id and n.status in ('open','in_progress','pending_approval')) as open_ncr
        from job_cards jc join work_orders w on w.id = jc.work_order_id
          join workstations ws on ws.id = jc.workstation_id and ws.code = 'THU-AP'
          join products p on p.id = w.product_id left join projects pr on pr.id = w.project_id
        where w.status in ('released','in_process') and jc.status <> 'Cancelled' and jc.completed_qty > qc_gate_passed(w.id)) x), '[]'),
    -- 2) Lệnh đã xong mọi công đoạn nhưng chưa đủ phiếu kiểm cuối → chưa nhập kho thành phẩm được
    'final', coalesce((select jsonb_agg(row_to_json(x) order by x.wo_code) from (
        select w.id as work_order_id, w.code as wo_code, pr.code as project_code, p.code as product_code, p.name as product_name, w.qty, w.produced_qty,
               qc_gate_passed(w.id) as passed_qty,
               (select count(*) from qc_inspections q where q.work_order_id = w.id and q.kind = 'final' and q.status = 'draft') as drafts,
               (select count(*) from qc_ncrs n where n.work_order_id = w.id and n.status in ('open','in_progress','pending_approval')) as open_ncr
        from work_orders w join products p on p.id = w.product_id left join projects pr on pr.id = w.project_id
        where w.status in ('released','in_process') and w.produced_qty < w.qty and qc_gate_passed(w.id) < w.qty
          and exists (select 1 from job_cards j where j.work_order_id = w.id and j.status <> 'Cancelled')
          and not exists (select 1 from job_cards j where j.work_order_id = w.id and j.status <> 'Cancelled' and j.completed_qty < w.qty)) x), '[]'),
    -- 3) Phiếu nhập kho (vật tư theo Heat/Lô) chưa có phiếu kiểm đầu vào đã chốt
    'incoming', coalesce((select jsonb_agg(row_to_json(x) order by x.created_at desc) from (
        select l.id as doc_line_id, d.doc_no, d.created_at, d.project_id, pr.code as project_code, m.code as material_code, m.name as material_name,
               u.code as unit, l.qty, l.heat_no, l.lot_no,
               (select count(*) from qc_inspections q where q.doc_line_id = l.id and q.status = 'draft') as drafts
        from stock_doc_lines l join stock_docs d on d.id = l.doc_id and d.doc_type = 'receipt' and d.status in ('posting','posted')
          join materials m on m.id = l.material_id and m.track_lot left join units u on u.id = m.unit_id left join projects pr on pr.id = d.project_id
        where d.created_at > now() - interval '120 days'
          and not exists (select 1 from qc_inspections q where q.doc_line_id = l.id and q.status = 'final' and q.superseded_by is null)
        order by d.created_at desc limit 100) x), '[]'),
    'draft_count', (select count(*) from qc_inspections where status = 'draft'),
    'ncr_open', (select count(*) from qc_ncrs where status in ('open','in_progress','pending_approval')),
    'ncr_pending_approval', (select count(*) from qc_ncrs where status = 'pending_approval'));
end $$;

-- Danh sách đối tượng để chọn khi lập phiếu mới (giới hạn 100 dòng, tìm theo chữ)
create or replace function qc_targets(p_kind text, p_q text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare q text := '%' || coalesce(nullif(btrim(p_q), ''), '') || '%';
begin
  perform qc_guard('view');
  if p_kind = 'incoming' then
    return coalesce((select jsonb_agg(row_to_json(x)) from (
      select 'doc_line' as type, l.id, d.doc_no || ' · ' || m.code || ' ' || m.name as label, pr.code as project_code, l.qty, coalesce(l.heat_no, l.lot_no) as heat_no, d.created_at
      from stock_doc_lines l join stock_docs d on d.id = l.doc_id and d.doc_type = 'receipt' and d.status <> 'cancelled'
        join materials m on m.id = l.material_id left join projects pr on pr.id = d.project_id
      where (d.doc_no || ' ' || m.code || ' ' || m.name || ' ' || coalesce(l.heat_no, '')) ilike q
      order by d.created_at desc limit 100) x), '[]');
  elsif p_kind = 'final' then
    return coalesce((select jsonb_agg(row_to_json(x)) from (
      select 'work_order' as type, w.id, w.code || ' · ' || p.code || ' ' || p.name as label, pr.code as project_code, w.qty, qc_gate_passed(w.id) as passed_qty, w.status
      from work_orders w join products p on p.id = w.product_id left join projects pr on pr.id = w.project_id
      where w.status in ('released','in_process','completed') and (w.code || ' ' || p.code || ' ' || p.name || ' ' || coalesce(pr.code, '')) ilike q
      order by w.created_at desc limit 100) x), '[]');
  else
    return coalesce((select jsonb_agg(row_to_json(x)) from (
      select * from (
        select 'job_card' as type, j.id, w.code || ' · ' || j.operation as label, pr.code as project_code, j.for_qty as qty, null::text as heat_no, j.status as status, w.created_at
        from job_cards j join work_orders w on w.id = j.work_order_id left join projects pr on pr.id = w.project_id
        where j.status in ('Open','Work In Progress','Completed') and (w.code || ' ' || j.operation || ' ' || coalesce(pr.code, '')) ilike q
        union all
        select 'weld', wd.id, 'Mối hàn ' || wd.code, pr.code, 1, null, wd.result, wd.created_at
        from welds wd left join projects pr on pr.id = wd.project_id
        where (wd.code || ' ' || coalesce(pr.code, '')) ilike q
        union all
        select 'work_order', w.id, w.code || ' · ' || p.code || ' ' || p.name, pr.code, w.qty, null, w.status, w.created_at
        from work_orders w join products p on p.id = w.product_id left join projects pr on pr.id = w.project_id
        where w.status in ('released','in_process') and (w.code || ' ' || p.code || ' ' || coalesce(pr.code, '')) ilike q
      ) u order by created_at desc limit 100) x), '[]');
  end if;
end $$;

-- ============ Hồ sơ chất lượng theo mã đơn (cho Cổng B2B dùng sau; KHÔNG có giá) ============
create or replace function qc_dossier_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform qc_guard('view');
  return coalesce((select jsonb_agg(row_to_json(x) order by x.last_at desc nulls last) from (
    select p.id as project_id, p.code, p.name, p.status,
      (select count(*) from work_orders w where w.project_id = p.id) as wo_count,
      (select count(*) from qc_inspections i where i.project_id = p.id and i.status = 'final' and i.superseded_by is null) as insp_total,
      (select count(*) from qc_inspections i where i.project_id = p.id and i.status = 'final' and i.superseded_by is null and i.result = 'pass') as insp_pass,
      (select count(*) from qc_inspections i where i.project_id = p.id and i.status = 'final' and i.superseded_by is null and i.result = 'fail') as insp_fail,
      (select count(*) from qc_ncrs n where n.project_id = p.id and n.status in ('open','in_progress','pending_approval')) as ncr_open,
      (select max(i.created_at) from qc_inspections i where i.project_id = p.id) as last_at
    from projects p
    where exists (select 1 from qc_inspections i where i.project_id = p.id) or exists (select 1 from work_orders w where w.project_id = p.id)
       or exists (select 1 from qc_ncrs n where n.project_id = p.id)) x), '[]');
end $$;

create or replace function qc_dossier(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  perform qc_guard('view');
  select jsonb_build_object(
    'project', jsonb_build_object('id', p.id, 'code', p.code, 'name', p.name, 'qty', p.qty, 'status', p.status, 'product_code', pr.code, 'product_name', pr.name),
    'work_orders', coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'code', w.code, 'qty', w.qty, 'produced_qty', w.produced_qty, 'status', w.status,
                    'gate_passed', qc_gate_passed(w.id)) order by w.created_at) from work_orders w where w.project_id = p.id), '[]'),
    'inspections', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'code', i.code, 'kind', i.kind, 'template_code', t.code, 'template_name', t.name,
                    'method', t.method, 'status', i.status, 'result', i.result, 'qty', i.qty, 'heat_no', i.heat_no, 'finalized_at', i.finalized_at,
                    'inspector', ip.full_name, 'finalized_by', fp.full_name, 'superseded', i.superseded_by is not null, 'erp_name', i.erp_name,
                    'target', case i.target_type when 'weld' then 'Mối hàn ' || wd.code when 'job_card' then wo.code || ' · ' || jc.operation
                                                when 'work_order' then 'Lệnh ' || wo.code else 'Phiếu nhập ' || d.doc_no || ' · ' || m.code end,
                    'results', coalesce((select jsonb_agg(jsonb_build_object('name', r.name, 'kind', r.kind, 'unit', r.unit, 'min', r.min_value, 'max', r.max_value,
                                   'value', case r.kind when 'numeric' then to_jsonb(r.value_num) when 'pass_fail' then to_jsonb(r.value_bool) else to_jsonb(r.value_text) end,
                                   'passed', r.passed) order by r.seq) from qc_inspection_results r where r.inspection_id = i.id), '[]'))
                    order by i.created_at)
                  from qc_inspections i join qc_templates t on t.id = i.template_id
                  left join profiles ip on ip.id = i.inspector_id left join profiles fp on fp.id = i.finalized_by
                  left join welds wd on wd.id = i.weld_id left join job_cards jc on jc.id = i.job_card_id left join work_orders wo on wo.id = i.work_order_id
                  left join stock_doc_lines l on l.id = i.doc_line_id left join stock_docs d on d.id = l.doc_id left join materials m on m.id = i.material_id
                  where i.project_id = p.id and i.status = 'final'), '[]'),
    'welds', coalesce((select jsonb_agg(jsonb_build_object('id', wd.id, 'code', wd.code, 'welder', wl.full_name, 'wps', ws.code, 'welded_at', wd.welded_at,
                    'result', wd.result, 'method', wd.inspection_method, 'inspected_at', wd.inspected_at) order by wd.code)
                  from welds wd left join welders wl on wl.id = wd.welder_id left join wps ws on ws.id = wd.wps_id where wd.project_id = p.id), '[]'),
    -- Heat No. vật tư đã dùng: cấp cho xưởng (transfer) và tiêu hao khi hoàn thành (issue), kèm kết quả kiểm đầu vào của chính Heat đó
    'heats', coalesce((select jsonb_agg(row_to_json(h) order by h.material_code, h.heat_no) from (
        select m.code as material_code, m.name as material_name, sl.heat_no,
               coalesce(sum(-sl.qty) filter (where sl.source = 'transfer' and sl.qty < 0), 0) as issued_qty,
               coalesce(sum(-sl.qty) filter (where sl.source = 'issue' and sl.qty < 0), 0) as consumed_qty,
               max(sl.at) as last_at,
               (select string_agg(distinct q.code || ' ' || case q.result when 'pass' then 'đạt' else 'không đạt' end, ', ')
                  from qc_inspections q where q.kind = 'incoming' and q.status = 'final' and q.superseded_by is null
                   and q.material_id = sl.material_id and q.heat_no = sl.heat_no) as incoming_check
        from stock_ledger sl join materials m on m.id = sl.material_id
        where sl.heat_no is not null and sl.qty < 0
          and (sl.project_id = p.id or exists (select 1 from stock_docs sd where sd.id = sl.doc_id and sd.project_id = p.id))
        group by m.code, m.name, sl.heat_no, sl.material_id) h), '[]'),
    'ncrs', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'code', n.code, 'title', n.title, 'description', n.description, 'cause', n.cause,
                    'disposition', n.disposition, 'status', n.status, 'created_at', n.created_at, 'closed_at', n.closed_at,
                    'cost', case when has_perm('prices','view') then (select c.cost from qc_ncr_costs c where c.ncr_id = n.id) end) order by n.created_at)
                  from qc_ncrs n where n.project_id = p.id), '[]')
  ) into r
  from projects p left join products pr on pr.id = p.product_id where p.id = p_project;
  if r is null then raise exception 'Không thấy mã đơn'; end if;
  return r;
end $$;

-- ============ Hàm cho bridge ============
insert into outbox_entities(entity, module) values ('qc_template','qc'), ('qc_inspection','qc') on conflict do nothing;

create or replace function bridge_qc_payload(p_entity text, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  perform bridge_guard();
  case p_entity
  when 'qc_template' then
    select to_jsonb(t) || jsonb_build_object('params', coalesce((select jsonb_agg(to_jsonb(p) order by p.seq) from qc_template_params p where p.template_id = t.id), '[]'))
      into r from qc_templates t where t.id = p_id;
  when 'qc_inspection' then
    select to_jsonb(i) || jsonb_build_object(
      'template_code', t.code, 'template_name', t.name, 'method', t.method,
      'project_code', (select code from projects where id = i.project_id),
      'inspector_name', (select full_name from profiles where id = i.finalized_by),
      'replaces_erp', (select erp_name from qc_inspections where id = i.replaces_id),
      'item_entity', case when i.kind = 'incoming' then 'material' else 'product' end,
      'item_id', case when i.kind = 'incoming' then i.material_id else (select product_id from work_orders where id = i.work_order_id) end,
      'wo_code', (select code from work_orders where id = i.work_order_id),
      'ref_type', case
         when i.target_type = 'doc_line' then (select d.erp_doctype from stock_doc_lines l join stock_docs d on d.id = l.doc_id where l.id = i.doc_line_id)
         else 'Job Card' end,
      'ref_name', case
         when i.target_type = 'doc_line' then (select d.erp_name from stock_doc_lines l join stock_docs d on d.id = l.doc_id where l.id = i.doc_line_id)
         when i.target_type = 'job_card' then (select erp_name from job_cards where id = i.job_card_id)
         when i.target_type = 'work_order' then (select j.erp_name from job_cards j left join workstations ws on ws.id = j.workstation_id
              where j.work_order_id = i.work_order_id and j.status <> 'Cancelled' order by (ws.code = 'THU-AP') desc nulls last, j.seq desc limit 1)
         else (select j.erp_name from job_cards j join work_orders w on w.id = j.work_order_id
              where w.project_id = i.project_id and j.status <> 'Cancelled' order by (j.operation ilike '%hàn%') desc, w.created_at desc, j.seq limit 1) end,
      'results', coalesce((select jsonb_agg(to_jsonb(x) - 'inspection_id' order by x.seq) from qc_inspection_results x where x.inspection_id = i.id), '[]'))
      into r from qc_inspections i join qc_templates t on t.id = i.template_id where i.id = p_id;
  else raise exception 'entity không hỗ trợ: %', p_entity;
  end case;
  return r;
end $$;

create or replace function bridge_qc_synced(p_entity text, p_id uuid, p_erp text, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform bridge_guard();
  if p_entity = 'qc_template' then
    update qc_templates set erp_name = p_erp, erp_error = null, erp_synced_at = now() where id = p_id;
    perform bridge_link('qc_template', p_id, 'Quality Inspection Template', p_erp);
  else
    update qc_inspections set erp_name = p_erp, erp_status = p_status, erp_error = null, erp_synced_at = now() where id = p_id;
    perform bridge_link('qc_inspection', p_id, 'Quality Inspection', p_erp);
  end if;
end $$;

create or replace function bridge_on_failed_qc_inspection(p_id uuid, p_error text) returns void
language plpgsql security definer set search_path = public as $$
begin
  update qc_inspections set erp_error = left(p_error, 1000) where id = p_id;
end $$;
create or replace function bridge_on_failed_qc_template(p_id uuid, p_error text) returns void
language plpgsql security definer set search_path = public as $$
begin
  update qc_templates set erp_error = left(p_error, 1000) where id = p_id;
end $$;

revoke all on function bridge_qc_payload(text,uuid), bridge_qc_synced(text,uuid,text,text), bridge_on_failed_qc_inspection(uuid,text),
  bridge_on_failed_qc_template(uuid,text) from public, anon, authenticated;
revoke all on function qc_score(uuid), qc_open_ncr(uuid), qc_notify_approvers(text,text,text), qc_result_text(qc_inspection_results),
  qc_gate_wo_completion() from public, anon, authenticated;
revoke all on function qc_guard(text) from public, anon;
revoke all on function qc_gate_passed(uuid), qc_template_save(uuid,jsonb,jsonb), qc_inspection_get(uuid), qc_inspection_save(uuid,jsonb,jsonb),
  qc_inspection_delete_draft(uuid), qc_file_add(uuid,text,text,bigint), qc_file_remove(uuid), qc_inspection_finalize(uuid), qc_inspection_replace(uuid),
  qc_sync_retry(uuid), qc_ncr_save(uuid,jsonb), qc_ncr_action(uuid,text,text), qc_ncr_set_cost(uuid,numeric), qc_pending(), qc_targets(text,text),
  qc_dossier_list(), qc_dossier(uuid) from public, anon;
grant execute on function qc_gate_passed(uuid), qc_template_save(uuid,jsonb,jsonb), qc_inspection_get(uuid), qc_inspection_save(uuid,jsonb,jsonb),
  qc_inspection_delete_draft(uuid), qc_file_add(uuid,text,text,bigint), qc_file_remove(uuid), qc_inspection_finalize(uuid), qc_inspection_replace(uuid),
  qc_sync_retry(uuid), qc_ncr_save(uuid,jsonb), qc_ncr_action(uuid,text,text), qc_ncr_set_cost(uuid,numeric), qc_pending(), qc_targets(text,text),
  qc_dossier_list(), qc_dossier(uuid), qc_guard(text) to authenticated;

-- ============ Mẫu kiểm chuẩn ============
do $$
declare t jsonb; p jsonb; tid uuid; n int;
  data jsonb := '[
   {"code":"THU-AP-TL","name":"Thử áp thuỷ lực","kind":"final","method":"hydro","gate":true,
    "note":"Phiếu CUỐI CÙNG mở cổng nhập kho thành phẩm. Áp suất thử tối thiểu nhập ở cột Giới hạn dưới khi lập phiếu (vd 1,3 × áp suất thiết kế).",
    "params":[
      {"n":"Áp suất thiết kế","k":"numeric","u":"bar","r":true},
      {"n":"Áp suất thử thực tế","k":"numeric","u":"bar","r":true,"e":true,"h":"Nhập áp suất thử tối thiểu theo hồ sơ thiết kế vào Giới hạn dưới"},
      {"n":"Thời gian giữ áp","k":"numeric","u":"phút","min":30,"r":true},
      {"n":"Áp suất sụt trong thời gian giữ","k":"numeric","u":"bar","max":0,"r":true,"h":"Không sụt áp = 0"},
      {"n":"Không rò rỉ, không biến dạng thấy được","k":"pass_fail","r":true,"h":"Đạt khi không rò rỉ, không biến dạng"},
      {"n":"Nhiệt độ nước thử","k":"numeric","u":"°C","r":false},
      {"n":"Đồng hồ áp suất (số hiệu / hạn kiểm định)","k":"text","r":true},
      {"n":"Số chế tạo bình (nếu có)","k":"text","r":false}]},
   {"code":"THU-KIN","name":"Thử kín khí","kind":"final","method":"pneumatic","gate":true,
    "note":"Thử kín bằng khí nén / khí trơ. Mở cổng nhập kho giống thử áp thuỷ lực.",
    "params":[
      {"n":"Áp suất thử khí","k":"numeric","u":"bar","r":true,"e":true,"h":"Nhập áp suất thử tối thiểu vào Giới hạn dưới"},
      {"n":"Thời gian giữ áp","k":"numeric","u":"phút","min":10,"r":true},
      {"n":"Áp suất sụt trong thời gian giữ","k":"numeric","u":"bar","max":0,"r":true},
      {"n":"Không rò khi quét bọt xà phòng","k":"pass_fail","r":true},
      {"n":"Đồng hồ áp suất (số hiệu / hạn kiểm định)","k":"text","r":true}]},
   {"code":"MOI-HAN-VT","name":"Kiểm mối hàn bằng mắt (VT)","kind":"in_process","method":"VT","gate":false,
    "params":[
      {"n":"Tiêu chuẩn chấp nhận","k":"text","r":true},
      {"n":"Không nứt, không ngấu, không cháy cạnh, không rỗ khí bề mặt","k":"pass_fail","r":true},
      {"n":"Chiều cao gia cường","k":"numeric","u":"mm","min":0,"max":3,"r":true,"e":true,"h":"Điều chỉnh giới hạn theo chiều dày vật liệu"},
      {"n":"Biên dạng mối hàn đều, chuyển tiếp trơn","k":"pass_fail","r":true}]},
   {"code":"MOI-HAN-PT","name":"Kiểm mối hàn thẩm thấu (PT)","kind":"in_process","method":"PT","gate":false,
    "params":[
      {"n":"Tiêu chuẩn chấp nhận","k":"text","r":true},
      {"n":"Thời gian thấm","k":"numeric","u":"phút","min":10,"r":true},
      {"n":"Không có chỉ thị vượt giới hạn chấp nhận","k":"pass_fail","r":true},
      {"n":"Vật liệu thấm (lô / hạn dùng)","k":"text","r":false}]},
   {"code":"MOI-HAN-UT","name":"Kiểm mối hàn siêu âm (UT)","kind":"in_process","method":"UT","gate":false,
    "params":[
      {"n":"Tiêu chuẩn chấp nhận","k":"text","r":true},
      {"n":"Thiết bị / đầu dò / block chuẩn","k":"text","r":true},
      {"n":"Không có chỉ thị vượt ngưỡng chấp nhận","k":"pass_fail","r":true},
      {"n":"Chiều dày đo tại mối hàn","k":"numeric","u":"mm","r":false}]},
   {"code":"MOI-HAN-RT","name":"Kiểm mối hàn chụp phim (RT)","kind":"in_process","method":"RT","gate":false,
    "params":[
      {"n":"Tiêu chuẩn chấp nhận","k":"text","r":true},
      {"n":"Số phim / mã vị trí chụp","k":"text","r":true},
      {"n":"Chất lượng ảnh đạt (thấy dây chỉ số IQI)","k":"pass_fail","r":true},
      {"n":"Không nứt, không ngấu, không thấu","k":"pass_fail","r":true},
      {"n":"Rỗ khí / lẫn xỉ trong giới hạn chấp nhận","k":"pass_fail","r":true}]},
   {"code":"KICH-THUOC","name":"Kiểm kích thước","kind":"in_process","method":"dimension","gate":false,
    "params":[
      {"n":"Bản vẽ / Rev kiểm theo","k":"text","r":true},
      {"n":"Đường kính ngoài","k":"numeric","u":"mm","r":true,"e":true,"h":"Nhập dung sai (Giới hạn dưới / trên) theo bản vẽ"},
      {"n":"Chiều dài tổng","k":"numeric","u":"mm","r":true,"e":true},
      {"n":"Chiều dày thành sau gia công","k":"numeric","u":"mm","r":true,"e":true},
      {"n":"Độ ô van","k":"numeric","u":"%","max":1,"r":true},
      {"n":"Độ lệch đường tâm","k":"numeric","u":"mm","r":false,"e":true}]},
   {"code":"VT-DAUVAO","name":"Kiểm vật tư đầu vào (CO/CQ, Heat No.)","kind":"incoming","method":"material","gate":false,
    "params":[
      {"n":"Có chứng chỉ chất lượng CQ / MTC kèm lô hàng","k":"pass_fail","r":true},
      {"n":"Có chứng nhận xuất xứ CO","k":"pass_fail","r":true},
      {"n":"Heat No. ghi trên chứng chỉ","k":"text","r":true},
      {"n":"Heat No. trên vật tư khớp chứng chỉ","k":"pass_fail","r":true},
      {"n":"Mác thép / tiêu chuẩn khớp yêu cầu đặt hàng","k":"pass_fail","r":true},
      {"n":"Ngoại quan đạt (không nứt, gỉ sâu, cong vênh)","k":"pass_fail","r":true},
      {"n":"Chiều dày / kích thước đo thực tế","k":"numeric","u":"mm","r":false,"e":true},
      {"n":"Số lượng thực nhận khớp phiếu nhập","k":"pass_fail","r":true}]}
  ]';
begin
  for t in select value from jsonb_array_elements(data) loop
    if exists (select 1 from qc_templates where code = t->>'code') then continue; end if;
    insert into qc_templates(code, name, kind, method, gate, note) values (t->>'code', t->>'name', t->>'kind', t->>'method', (t->>'gate')::boolean, t->>'note')
    returning id into tid;
    n := 0;
    for p in select value from jsonb_array_elements(t->'params') loop
      n := n + 1;
      insert into qc_template_params(template_id, seq, name, kind, unit, min_value, max_value, required, limits_editable, hint)
      values (tid, n, p->>'n', p->>'k', p->>'u', (p->>'min')::numeric, (p->>'max')::numeric, coalesce((p->>'r')::boolean, true), coalesce((p->>'e')::boolean, false), p->>'h');
    end loop;
    perform erp_enqueue('qc_template', tid);
  end loop;
end $$;
