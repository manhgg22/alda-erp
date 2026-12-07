-- 0005 — Sản xuất: đơn hàng & dự án, tiến độ, lỗi phát sinh, sổ cắt, hàn & kiểm tra

-- Mẫu tiến độ (các bước chuẩn của một loại dự án)
create table if not exists progress_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  note text
);
create table if not exists progress_template_steps (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references progress_templates(id) on delete cascade,
  seq int not null,
  name text not null,                                 -- vd: Thiết kế, Cắt, Hàn, Sơn, Đóng gói
  weight numeric not null default 1                   -- trọng số tính % tiến độ
);

-- Đơn hàng & dự án sản xuất
create table if not exists projects (
  id uuid primary key default gen_random_uuid(),
  code text unique,                                   -- DA-2612-0001
  name text not null,
  sales_order_id uuid references sales_orders(id),
  customer_id uuid references partners(id),
  product_id uuid references products(id),
  qty numeric not null default 1,
  delivered_qty numeric not null default 0,           -- đã giao
  due_date date,                                      -- hạn giao
  kind text,                                          -- loại
  status text not null default 'planning'
    check (status in ('planning','waiting_tech','producing','blocked','paused','done','cancelled')),
  situation text,                                     -- tình hình (ghi chú ngắn)
  template_id uuid references progress_templates(id),
  owner_id uuid references profiles(id),              -- phụ trách
  created_by uuid default auth.uid() references profiles(id),
  created_at timestamptz not null default now()
);

drop trigger if exists trg_code on projects;
create trigger trg_code before insert on projects for each row execute function set_doc_code('DA');

alter table stock_docs drop constraint if exists stock_docs_project_fk;
alter table stock_docs add constraint stock_docs_project_fk foreign key (project_id) references projects(id);
alter table pr_line_allocations drop constraint if exists pr_alloc_project_fk;
alter table pr_line_allocations add constraint pr_alloc_project_fk foreign key (project_id) references projects(id) on delete cascade;

-- Bảng tiến độ / Gantt: các bước của từng dự án
create table if not exists project_steps (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  seq int not null,
  name text not null,
  weight numeric not null default 1,
  plan_start date, plan_end date,
  actual_start date, actual_end date,
  progress numeric not null default 0 check (progress between 0 and 100),
  assignee_id uuid references profiles(id)
);

-- Áp mẫu tiến độ vào dự án
create or replace function apply_progress_template(p_project uuid, p_template uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not has_perm('production','edit') then raise exception 'Không có quyền'; end if;
  delete from project_steps where project_id = p_project;
  insert into project_steps(project_id, seq, name, weight)
  select p_project, seq, name, weight from progress_template_steps where template_id = p_template order by seq;
  update projects set template_id = p_template where id = p_project;
end $$;

-- Kiểm tra đơn (checklist trước khi chuyển kỹ thuật/sản xuất)
create table if not exists project_checks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  item text not null,
  ok boolean,
  checked_by uuid references profiles(id),
  checked_at timestamptz,
  note text
);

-- Báo cáo sản lượng
create table if not exists production_outputs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  step_id uuid references project_steps(id),
  work_date date not null default (now() at time zone 'Asia/Ho_Chi_Minh')::date,
  qty numeric not null check (qty >= 0),
  reported_by uuid default auth.uid() references profiles(id),
  note text
);

-- Lỗi & phát sinh
create table if not exists project_issues (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  title text not null,
  kind text not null default 'defect' check (kind in ('defect','change','delay','other')),
  severity text not null default 'medium' check (severity in ('low','medium','high')),
  status text not null default 'open' check (status in ('open','in_progress','resolved','closed')),
  cost numeric default 0,                             -- chi phí phát sinh
  reported_by uuid default auth.uid() references profiles(id),
  assignee_id uuid references profiles(id),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

-- Tổng hợp dự án (cột "Tiến độ sản xuất", KPI)
create or replace view projects_v with (security_invoker = true) as
select p.*, c.name as customer_name, pr.name as product_name, o.full_name as owner_name,
  coalesce((select round(sum(progress * weight) / nullif(sum(weight),0)) from project_steps s where s.project_id = p.id), 0) as progress_pct,
  (p.status not in ('done','cancelled') and p.due_date < (now() at time zone 'Asia/Ho_Chi_Minh')::date) as overdue,
  (p.status not in ('done','cancelled') and p.due_date between (now() at time zone 'Asia/Ho_Chi_Minh')::date
       and (now() at time zone 'Asia/Ho_Chi_Minh')::date + 14) as due_in_14d
from projects p
left join partners_v c on c.id = p.customer_id
left join products pr on pr.id = p.product_id
left join profiles o on o.id = p.owner_id;

-- Nhu cầu vật tư dự án theo BOM − đã xuất cho dự án = phần còn thiếu ("lấy nhanh phần còn thiếu trong BOM dự án")
create or replace view project_material_needs with (security_invoker = true) as
select p.id as project_id, bi.material_id,
       sum(bi.qty * p.qty) as required_qty,
       coalesce((select -sum(sl.qty) from stock_ledger sl join stock_docs d on d.id = sl.doc_id
                  where d.project_id = p.id and sl.material_id = bi.material_id and sl.qty < 0), 0) as issued_qty
from projects p
join bom b on b.product_id = p.product_id and b.is_active
join bom_items bi on bi.bom_id = b.id
group by p.id, bi.material_id;

-- ================= SỔ CẮT VẬT LIỆU =================
create table if not exists cutting_jobs (
  id uuid primary key default gen_random_uuid(),
  code text unique,                                   -- SC-2612-0001
  project_id uuid references projects(id),
  material_id uuid not null references materials(id),
  plate_code text,                                    -- mã tấm
  heat_no text,                                       -- số heat (truy vết)
  status text not null default 'pending' check (status in ('pending','cut','cancelled')),  -- Chờ cắt / Đã cắt
  method_note text,                                   -- cách cắt (chi tiết)
  cut_by uuid references profiles(id),
  cut_at timestamptz,
  created_at timestamptz not null default now()
);
drop trigger if exists trg_code on cutting_jobs;
create trigger trg_code before insert on cutting_jobs for each row execute function set_doc_code('SC');

create table if not exists cutting_pieces (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references cutting_jobs(id) on delete cascade,
  piece_code text,                                    -- mã miếng
  part_name text,                                     -- tên chi tiết
  length_mm numeric, width_mm numeric, thickness_mm numeric,
  qty int not null default 1,
  remnant boolean not null default false              -- phần dư tái sử dụng
);

-- ================= HÀN & KIỂM TRA =================
create table if not exists welders (                  -- Thợ hàn
  id uuid primary key default gen_random_uuid(),
  employee_id uuid references employees(id),
  code text unique,
  full_name text not null,
  certificate text,
  cert_expiry date,
  active boolean not null default true
);

create table if not exists wps (                      -- Quy trình hàn (WPS)
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  process text,                                       -- SMAW/GMAW/FCAW...
  base_material text,
  filler text,
  position text,
  thickness_range text,
  file_path text,
  note text
);

create table if not exists welds (                    -- Mối hàn
  id uuid primary key default gen_random_uuid(),
  code text not null,                                 -- mã mối hàn
  project_id uuid references projects(id),
  welder_id uuid references welders(id),
  wps_id uuid references wps(id),
  welded_at date,
  result text not null default 'pending' check (result in ('pending','pass','fail','repair')),
  inspection_method text,                             -- VT/UT/MT/RT
  inspector_id uuid references profiles(id),
  inspected_at timestamptz,
  note text,
  created_at timestamptz not null default now(),
  unique (project_id, code)
);
