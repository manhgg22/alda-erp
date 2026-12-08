-- 0060 — HẠNG MỤC 1 BÁN HÀNG & CRM + HẠNG MỤC 2 DỰ ÁN / ĐƠN HÀNG (mã DA-YYYY-NNNN, mốc T0–T9) — phần BẢNG
--
-- Luồng:  Yêu cầu khách (sales_leads, Zalo/điện thoại/nhà thầu…)
--           → Báo giá bán (sales_quotes, phiên bản, VAT từng dòng, chiết khấu; duyệt theo sales_approval_rules)
--           → Hợp đồng (sales_contracts + sales_contract_lines + contract_payment_terms)  — duyệt
--           → TỰ ĐỘNG: Dự án DA-YYYY-NNNN (mẫu T0–T9, T0–T2 xong) + Đơn bán (sales_orders) → ERPNext Sales Order
--           → Phụ lục (sales_contract_amendments, có duyệt) — cách DUY NHẤT để đổi hợp đồng đã duyệt
--           → Giao hàng (sales_deliveries, lái xe xác nhận trên điện thoại) → ERPNext Delivery Note → mốc T9
--
-- Bảng ổn định cho module Tài chính:  contract_payment_terms  (xem chú thích cột bên dưới).
-- Hàm/RPC ở 20261209000610_sales_crm_rpc.sql; cầu nối ERPNext ở 20261209000620_sales_erpnext.sql.
-- Chạy lại được (if not exists / on conflict / drop … if exists).

-- ============ 1. Phân quyền ============
--  sales            : yêu cầu khách, báo giá, hợp đồng (view/create/update/approve)
--  sales.prices     : thấy giá & tiền bán hàng (đơn giá, giá trị HĐ, đợt thanh toán). Lái xe/kho/xưởng/QC/kỹ thuật = KHÔNG.
--  sales.delivery   : phiếu giao hàng (lái xe: view/update = nhận chuyến, xác nhận đã giao)
insert into role_permissions(role_id, module, action, allowed) values
  ('sales','sales','approve',false),                -- kinh doanh không tự duyệt; duyệt theo quy tắc (mặc định admin)
  ('sales','sales.prices','view',true),
  ('sales','sales.delivery','view',true), ('sales','sales.delivery','create',true), ('sales','sales.delivery','update',true),
  ('accountant','sales','view',true),               -- Tài chính đọc HĐ, đợt thanh toán, đơn bán, phiếu giao để lập hoá đơn
  ('accountant','sales.prices','view',true),
  ('accountant','sales.delivery','view',true),
  ('engineer','sales.prices','view',false),         -- kỹ thuật xem đơn/hợp đồng (phạm vi, thông số) nhưng không thấy giá
  ('qc','sales.prices','view',false),
  ('purchasing','sales.prices','view',false),
  ('production','sales.prices','view',false),
  ('warehouse','sales.prices','view',false),
  ('warehouse','sales.delivery','view',true), ('warehouse','sales.delivery','create',true), ('warehouse','sales.delivery','update',true),
  ('driver','sales.prices','view',false),
  ('driver','sales.delivery','view',true), ('driver','sales.delivery','update',true),
  ('base','sales.prices','view',false)
on conflict (role_id, module, action) do nothing;

-- ============ 2. Mã đơn DA-YYYY-NNNN (đánh số theo năm, giữ nguyên mã cũ) ============
create or replace function next_project_code() returns text
language plpgsql security definer set search_path = public as $$
declare y text := to_char(now() at time zone 'Asia/Ho_Chi_Minh', 'YYYY'); per text := 'Y' || y; mx int; n int;
begin
  insert into doc_sequences(prefix, period, last_no) values ('DA', per, 0) on conflict (prefix, period) do nothing;
  perform 1 from doc_sequences where prefix = 'DA' and period = per for update;      -- khoá: 2 đơn cùng lúc không trùng số
  -- mã đã có (nhập tay / dữ liệu cũ dạng DA-2026-0005) → số mới luôn lớn hơn
  select coalesce(max((regexp_match(code, '^DA-' || y || '-(\d+)$'))[1]::int), 0) into mx from projects where code like 'DA-' || y || '-%';
  update doc_sequences set last_no = greatest(last_no, mx) + 1 where prefix = 'DA' and period = per returning last_no into n;
  return 'DA-' || y || '-' || lpad(n::text, 4, '0');
end $$;
revoke all on function next_project_code() from public, anon, authenticated;

create or replace function set_project_code() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.code is null or btrim(new.code) = '' then new.code := next_project_code(); end if;
  return new;
end $$;
drop trigger if exists trg_code on projects;
create trigger trg_code before insert on projects for each row execute function set_project_code();

-- ============ 3. Dự án: thêm liên kết bán hàng + ghi chú mốc ============
alter table projects add column if not exists contract_id uuid references sales_contracts(id);
alter table projects add column if not exists lead_id uuid;
alter table project_steps add column if not exists note text;
alter table project_steps add column if not exists source text;           -- auto:bom / auto:po / auto:receipt / auto:wo / auto:delivery / manual / sales
alter table project_steps add column if not exists done_by uuid references profiles(id);
alter table project_steps add column if not exists updated_at timestamptz not null default now();

-- Mẫu T0–T9 (đã có từ 20261208000100_gobot.sql; tạo lại nếu DB trống thiếu)
insert into progress_templates (id, name, note)
select 'a1da0000-0000-4000-8000-000000000010', 'Mốc đơn hàng T0–T9', 'Luồng chuẩn ALDA: hỏi hàng → báo giá → ký HĐ → bản vẽ → khách duyệt → BOM → đặt mua → về kho → gia công → thử áp & giao'
where not exists (select 1 from progress_templates where id = 'a1da0000-0000-4000-8000-000000000010');
insert into progress_template_steps (template_id, seq, name, weight)
select 'a1da0000-0000-4000-8000-000000000010', s.seq, s.name, s.weight
from (values (0,'T0 · Tiếp nhận yêu cầu',0.5),(1,'T1 · Báo giá',1),(2,'T2 · Ký hợp đồng',0.5),(3,'T3 · Bản vẽ',1.5),(4,'T4 · Khách duyệt bản vẽ',0.5),
             (5,'T5 · BOM',1),(6,'T6 · Đặt mua vật tư',1),(7,'T7 · Vật tư về kho',1),(8,'T8 · Gia công',4),(9,'T9 · Thử áp & giao hàng',1)) s(seq,name,weight)
where not exists (select 1 from progress_template_steps where template_id = 'a1da0000-0000-4000-8000-000000000010');

-- ============ 4. CRM — Yêu cầu khách hàng ============
create table if not exists sales_leads (
  id uuid primary key default gen_random_uuid(),
  code text unique,                                         -- YC-2612-0001
  source text not null default 'phone'
    check (source in ('zalo','phone','email','contractor','walk_in','website','other')),
  source_ref text,                                          -- tham chiếu nguồn: id tin GoBot/Zalo (chỉ ĐỌC), số máy, email gốc…
  customer_id uuid references partners(id),                 -- null = khách mới chưa có trong danh mục
  customer_name text,                                       -- tên khách khi chưa có trong partners
  contact_name text, phone text, email text, address text,
  title text not null,                                      -- tóm tắt nhu cầu: "Bình khí nén 5 m³ × 2"
  product_id uuid references products(id),
  qty numeric not null default 1 check (qty > 0),
  specs jsonb not null default '{}'::jsonb,                 -- thông số: capacity_l, pressure_bar, material, standard, temperature…
  requirement text,                                         -- mô tả yêu cầu kỹ thuật tự do
  expected_date date,                                       -- khách cần hàng ngày
  estimated_value numeric,                                  -- giá trị dự kiến (nhạy cảm — chỉ sales.prices thấy qua view)
  owner_id uuid references profiles(id),                    -- người phụ trách (sale)
  respond_by date,                                          -- hạn phản hồi khách
  status text not null default 'new' check (status in ('new','quoting','won','lost','cancelled')),
  lost_reason text,
  project_id uuid references projects(id),                  -- đơn DA-… khi thắng
  won_at timestamptz, closed_at timestamptz,
  created_by uuid default auth.uid() references profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (customer_id is not null or nullif(btrim(customer_name), '') is not null)
);
drop trigger if exists trg_code on sales_leads;
create trigger trg_code before insert on sales_leads for each row execute function set_doc_code('YC');
create index if not exists sales_leads_status_idx on sales_leads(status, respond_by);

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'projects_lead_fk') then
    alter table projects add constraint projects_lead_fk foreign key (lead_id) references sales_leads(id);
  end if;
end $$;

create table if not exists sales_lead_activities (                -- nhật ký trao đổi
  id bigint generated always as identity primary key,
  lead_id uuid not null references sales_leads(id) on delete cascade,
  kind text not null default 'note' check (kind in ('note','call','zalo','email','meeting','status','system')),
  body text not null,
  at timestamptz not null default now(),
  by_user uuid default auth.uid() references profiles(id)
);
create index if not exists sales_lead_activities_lead_idx on sales_lead_activities(lead_id, at desc);

-- ============ 5. Quy tắc duyệt (cấu hình được — admin sửa) ============
create table if not exists sales_approval_rules (
  id uuid primary key default gen_random_uuid(),
  doc_type text not null check (doc_type in ('quote','contract','amendment')),
  kind text not null check (kind in ('below_ref_price','margin_below','discount_above','deposit_below','value_above','always')),
  threshold numeric not null default 0,      -- below_ref_price: % được phép thấp hơn giá tham chiếu · margin_below: % biên LN tối thiểu
                                             -- discount_above: % CK tối đa · deposit_below: % cọc tối thiểu · value_above: số tiền
  name text not null,
  approver_role text not null default 'admin' references roles(id),   -- ai duyệt (admin luôn duyệt được)
  active boolean not null default true,
  sort int not null default 0,
  unique (doc_type, kind)
);
insert into sales_approval_rules(doc_type, kind, threshold, name, sort) values
  ('quote','below_ref_price', 0, 'Giá bán thấp hơn giá tham chiếu (bảng giá)', 1),
  ('quote','margin_below', 15, 'Biên lợi nhuận dưới 15% (dòng có giá vốn dự kiến)', 2),
  ('quote','discount_above', 10, 'Chiết khấu một dòng trên 10%', 3),
  ('quote','deposit_below', 25, 'Tạm ứng khi ký dưới 25%', 4),
  ('quote','value_above', 2000000000, 'Báo giá trên 2 tỷ đồng', 5),
  ('contract','always', 0, 'Mọi hợp đồng phải được duyệt (điều khoản, giá, khả năng đáp ứng vật tư)', 1),
  ('contract','deposit_below', 25, 'Hợp đồng có tạm ứng dưới 25%', 2),
  ('amendment','always', 0, 'Mọi phụ lục hợp đồng phải được duyệt', 1)
on conflict (doc_type, kind) do nothing;

-- ============ 6. Báo giá bán ============
create table if not exists sales_quotes (
  id uuid primary key default gen_random_uuid(),
  code text unique,                                         -- BGB-2612-0001 (phiên bản sau: …-R2)
  root_id uuid,                                             -- id phiên bản đầu (nhóm các phiên bản)
  prev_id uuid references sales_quotes(id),
  version int not null default 1,
  lead_id uuid references sales_leads(id),
  customer_id uuid references partners(id),                 -- bắt buộc khi gửi khách
  project_id uuid references projects(id),                  -- báo giá bổ sung cho đơn đã có
  title text not null,
  contact_name text,
  quote_date date not null default (now() at time zone 'Asia/Ho_Chi_Minh')::date,
  valid_until date,
  delivery_days int,                                        -- thời gian giao (ngày kể từ ký HĐ/tạm ứng)
  delivery_terms text,                                      -- điều kiện giao: tại xưởng / tại công trình, vận chuyển…
  payment_terms text,                                       -- điều kiện thanh toán (chữ)
  payment_plan jsonb not null default '[{"name":"Tạm ứng khi ký hợp đồng","percent":25,"trigger":"contract_signed","due_days":0},{"name":"Thanh toán trước khi giao hàng","percent":75,"trigger":"before_delivery","due_days":0}]'::jsonb,
  warranty text,
  note text,
  subtotal numeric not null default 0,                      -- tiền hàng sau chiết khấu, chưa VAT
  discount_total numeric not null default 0,
  vat_total numeric not null default 0,
  total numeric not null default 0,                         -- tổng thanh toán (gồm VAT)
  status text not null default 'draft'
    check (status in ('draft','pending','approved','rejected','sent','won','lost','superseded','cancelled')),
  needs_approval boolean not null default false,
  approval_hits jsonb not null default '[]'::jsonb,
  submitted_by uuid references profiles(id), submitted_at timestamptz,
  approved_by uuid references profiles(id), approved_at timestamptz,
  reject_reason text, sent_at timestamptz, won_at timestamptz, lost_reason text,
  owner_id uuid default auth.uid() references profiles(id),
  created_by uuid default auth.uid() references profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  erp_name text, erp_error text
);
create index if not exists sales_quotes_lead_idx on sales_quotes(lead_id);
create index if not exists sales_quotes_root_idx on sales_quotes(root_id, version);

create table if not exists sales_quote_lines (
  id uuid primary key default gen_random_uuid(),
  quote_id uuid not null references sales_quotes(id) on delete cascade,
  seq int not null default 1,
  product_id uuid references products(id),
  description text not null,
  specs text,
  unit text not null default 'bộ',
  qty numeric not null check (qty > 0),
  unit_price numeric not null default 0 check (unit_price >= 0),
  discount_pct numeric not null default 0 check (discount_pct between 0 and 100),
  vat_rate numeric not null default 10 check (vat_rate in (0,5,8,10)),
  ref_price numeric,                                        -- giá tham chiếu (bảng giá) tại thời điểm báo
  cost_price numeric,                                       -- giá vốn dự kiến / đơn vị (kỹ thuật bóc tách)
  amount numeric not null default 0,                        -- qty × đơn giá × (1 − CK)
  vat_amount numeric not null default 0,
  total numeric not null default 0
);
create index if not exists sales_quote_lines_quote_idx on sales_quote_lines(quote_id, seq);

-- ============ 7. Hợp đồng (mở rộng bảng có sẵn) ============
alter table sales_contracts drop constraint if exists sales_contracts_status_check;
alter table sales_contracts add constraint sales_contracts_status_check
  check (status in ('draft','pending','active','rejected','expired','closed','cancelled'));
alter table sales_contracts alter column status set default 'draft';
alter table sales_contracts
  add column if not exists quote_id uuid references sales_quotes(id),
  add column if not exists lead_id uuid references sales_leads(id),
  add column if not exists project_id uuid references projects(id),           -- dự án chính (DA-YYYY-NNNN)
  add column if not exists subtotal numeric not null default 0,
  add column if not exists vat_total numeric not null default 0,               -- value = tổng gồm VAT
  add column if not exists signed_date date,
  add column if not exists delivery_date date,                                 -- hạn giao theo HĐ
  add column if not exists delivery_terms text,
  add column if not exists payment_terms_text text,
  add column if not exists warranty text,
  add column if not exists note text,
  add column if not exists owner_id uuid references profiles(id),
  add column if not exists submitted_by uuid references profiles(id),
  add column if not exists submitted_at timestamptz,
  add column if not exists reject_reason text,
  add column if not exists approval_hits jsonb not null default '[]'::jsonb,
  add column if not exists activated_at timestamptz,
  add column if not exists updated_at timestamptz not null default now();

create table if not exists sales_contract_lines (
  id uuid primary key default gen_random_uuid(),
  contract_id uuid not null references sales_contracts(id) on delete cascade,
  seq int not null default 1,
  quote_line_id uuid references sales_quote_lines(id),
  product_id uuid references products(id),
  description text not null,
  specs text,
  unit text not null default 'bộ',
  qty numeric not null check (qty > 0),
  unit_price numeric not null default 0 check (unit_price >= 0),
  discount_pct numeric not null default 0 check (discount_pct between 0 and 100),
  vat_rate numeric not null default 10 check (vat_rate in (0,5,8,10)),
  amount numeric not null default 0,
  vat_amount numeric not null default 0,
  total numeric not null default 0,
  project_id uuid references projects(id)                   -- dự án sản xuất dòng này (gán khi HĐ duyệt)
);
create index if not exists sales_contract_lines_contract_idx on sales_contract_lines(contract_id, seq);

-- ĐỢT THANH TOÁN — module Tài chính đọc bảng này để thu theo đợt. TÊN CỘT CỐ ĐỊNH, chỉ thêm không đổi.
create table if not exists contract_payment_terms (
  id uuid primary key default gen_random_uuid(),
  contract_id uuid not null references sales_contracts(id) on delete cascade,
  seq int not null,                                         -- thứ tự đợt 1,2,3…
  name text not null,                                       -- "Tạm ứng khi ký hợp đồng"
  percent numeric check (percent is null or percent between 0 and 100),   -- % giá trị HĐ (gồm VAT)
  amount numeric not null check (amount >= 0),              -- số tiền đợt (gồm VAT) — số chuẩn để lập hoá đơn
  trigger_event text not null default 'other'
    check (trigger_event in ('contract_signed','before_delivery','delivered','acceptance','warranty_end','date','other')),
                                                            -- mốc kích hoạt: ký HĐ / trước giao / giao hàng / nghiệm thu / hết bảo hành / ngày cố định / khác
  trigger_note text,
  due_days int not null default 0,                          -- hạn thanh toán = ngày kích hoạt + due_days
  due_date date,                                            -- tự tính khi mốc xảy ra (hoặc nhập khi trigger_event = 'date')
  status text not null default 'pending'
    check (status in ('pending','due','invoiced','paid','cancelled')),   -- pending: chưa tới mốc · due: tới hạn thu
  triggered_at timestamptz,                                 -- lúc mốc xảy ra (do Bán hàng/hệ thống ghi)
  invoiced_amount numeric not null default 0,               -- Tài chính cập nhật
  paid_amount numeric not null default 0,                   -- Tài chính cập nhật
  amendment_id uuid,                                        -- phụ lục gần nhất đổi đợt này
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (contract_id, seq)
);
create index if not exists contract_payment_terms_status_idx on contract_payment_terms(status, due_date);

-- Phụ lục hợp đồng: đổi giá trị / phạm vi / hạn giao — có duyệt; áp vào HĐ khi duyệt
create table if not exists sales_contract_amendments (
  id uuid primary key default gen_random_uuid(),
  code text unique,                                         -- PL-2612-0001
  contract_id uuid not null references sales_contracts(id) on delete cascade,
  no int not null,                                          -- phụ lục số 1, 2…
  title text not null,
  reason text,
  new_delivery_date date,                                   -- null = giữ hạn giao
  scope_note text,                                          -- thay đổi phạm vi (chữ)
  lines jsonb,                                              -- null = giữ dòng; có = BỘ DÒNG MỚI (giữ "id" dòng cũ để nối đơn bán)
  terms jsonb,                                              -- null = giữ đợt thanh toán; có = đợt mới (đợt đã xuất HĐ/đã thu giữ nguyên)
  old_value numeric, new_value numeric,
  status text not null default 'draft' check (status in ('draft','pending','approved','rejected','cancelled')),
  approval_hits jsonb not null default '[]'::jsonb,
  before_snapshot jsonb,                                    -- HĐ trước khi áp phụ lục (lưu vết)
  created_by uuid default auth.uid() references profiles(id),
  submitted_by uuid references profiles(id), submitted_at timestamptz,
  approved_by uuid references profiles(id), approved_at timestamptz,
  reject_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (contract_id, no)
);
drop trigger if exists trg_code on sales_contract_amendments;
create trigger trg_code before insert on sales_contract_amendments for each row execute function set_doc_code('PL');
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'cpt_amendment_fk') then
    alter table contract_payment_terms add constraint cpt_amendment_fk foreign key (amendment_id) references sales_contract_amendments(id) on delete set null;
  end if;
end $$;

-- ============ 8. Đơn bán (mở rộng) ============
alter table sales_orders
  add column if not exists project_id uuid references projects(id),
  add column if not exists quote_id uuid references sales_quotes(id),
  add column if not exists subtotal numeric not null default 0,
  add column if not exists vat_total numeric not null default 0,              -- total = tổng gồm VAT
  add column if not exists delivery_terms text,
  add column if not exists ship_to text,
  add column if not exists erp_name text,
  add column if not exists erp_status text,                                   -- null / posting / synced / failed
  add column if not exists erp_error text,
  add column if not exists updated_at timestamptz not null default now();
alter table sales_order_lines
  add column if not exists seq int not null default 1,
  add column if not exists contract_line_id uuid references sales_contract_lines(id),
  add column if not exists project_id uuid references projects(id),
  add column if not exists unit text not null default 'bộ',
  add column if not exists discount_pct numeric not null default 0,
  add column if not exists vat_rate numeric not null default 10,
  add column if not exists amount numeric not null default 0,
  add column if not exists vat_amount numeric not null default 0,
  add column if not exists erp_line text;                                     -- tên dòng Sales Order Item

-- ============ 9. Giao hàng ============
create table if not exists sales_deliveries (
  id uuid primary key default gen_random_uuid(),
  code text unique,                                         -- GH-2612-0001
  sales_order_id uuid not null references sales_orders(id),
  customer_id uuid references partners(id),
  project_id uuid references projects(id),
  warehouse_id uuid not null references warehouses(id),     -- kho thành phẩm xuất
  planned_date date,
  vehicle_no text,                                          -- biển số xe
  driver_id uuid references profiles(id),                   -- lái xe
  ship_to text, contact_name text, contact_phone text,
  note text,
  status text not null default 'ready' check (status in ('ready','shipping','delivered','cancelled')),
  started_at timestamptz,
  received_by text,                                         -- người nhận ký
  received_at timestamptz,
  photos jsonb not null default '[]'::jsonb,                -- đường dẫn ảnh trong bucket delivery-photos
  driver_note text,
  confirmed_by uuid references profiles(id),
  erp_status text not null default 'none' check (erp_status in ('none','posting','posted','failed')),
  erp_name text, erp_error text,
  created_by uuid default auth.uid() references profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
drop trigger if exists trg_code on sales_deliveries;
create trigger trg_code before insert on sales_deliveries for each row execute function set_doc_code('GH');
create index if not exists sales_deliveries_driver_idx on sales_deliveries(driver_id, status);

create table if not exists sales_delivery_lines (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references sales_deliveries(id) on delete cascade,
  so_line_id uuid not null references sales_order_lines(id),
  product_id uuid references products(id),
  project_id uuid references projects(id),
  description text,
  qty numeric not null check (qty > 0),
  erp_line text
);

-- ============ 10. RLS: đọc qua quyền, ghi chỉ qua RPC ============
do $$
declare t text;
begin
  foreach t in array array['sales_leads','sales_lead_activities','sales_approval_rules','sales_quotes','sales_quote_lines',
    'sales_contract_lines','contract_payment_terms','sales_contract_amendments','sales_deliveries','sales_delivery_lines',
    'sales_contracts','sales_orders','sales_order_lines'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke insert, update, delete, truncate on %I from anon, authenticated', t);
    execute format('grant select on %I to authenticated', t);
  end loop;
end $$;

drop policy if exists sales_contracts_sel on sales_contracts;
drop policy if exists sales_contracts_ins on sales_contracts;
drop policy if exists sales_contracts_upd on sales_contracts;
drop policy if exists sales_contracts_del on sales_contracts;
drop policy if exists sales_orders_sel on sales_orders;
drop policy if exists sales_orders_ins on sales_orders;
drop policy if exists sales_orders_upd on sales_orders;
drop policy if exists sales_orders_del on sales_orders;
drop policy if exists sales_order_lines_sel on sales_order_lines;
drop policy if exists sales_order_lines_ins on sales_order_lines;
drop policy if exists sales_order_lines_upd on sales_order_lines;
drop policy if exists sales_order_lines_del on sales_order_lines;

-- Bảng có giá: cần sales:view + sales.prices:view. Người chỉ có sales:view (kỹ thuật, QC) đọc qua view *_v (giá bị che).
create or replace function sales_can_price() returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and has_perm('sales','view') and has_perm('sales.prices','view');
$$;
grant execute on function sales_can_price() to authenticated;

drop policy if exists sl_sel on sales_leads;              create policy sl_sel on sales_leads for select to authenticated using (has_perm('sales','view'));
drop policy if exists sla_sel on sales_lead_activities;   create policy sla_sel on sales_lead_activities for select to authenticated using (has_perm('sales','view'));
drop policy if exists sar_sel on sales_approval_rules;    create policy sar_sel on sales_approval_rules for select to authenticated using (has_perm('sales','view'));
drop policy if exists sq_sel on sales_quotes;             create policy sq_sel on sales_quotes for select to authenticated using (sales_can_price());
drop policy if exists sql_sel on sales_quote_lines;       create policy sql_sel on sales_quote_lines for select to authenticated using (sales_can_price());
drop policy if exists sc_sel on sales_contracts;          create policy sc_sel on sales_contracts for select to authenticated using (sales_can_price());
drop policy if exists scl_sel on sales_contract_lines;    create policy scl_sel on sales_contract_lines for select to authenticated using (sales_can_price());
drop policy if exists cpt_sel on contract_payment_terms;  create policy cpt_sel on contract_payment_terms for select to authenticated
  using (sales_can_price() or has_perm('finance','view'));
drop policy if exists sca_sel on sales_contract_amendments; create policy sca_sel on sales_contract_amendments for select to authenticated using (sales_can_price());
drop policy if exists so_sel on sales_orders;             create policy so_sel on sales_orders for select to authenticated using (sales_can_price());
drop policy if exists sol_sel on sales_order_lines;       create policy sol_sel on sales_order_lines for select to authenticated using (sales_can_price());
-- Phiếu giao KHÔNG có cột giá. Lái xe chỉ thấy chuyến của mình (hoặc chưa gán lái xe).
drop policy if exists sd_sel on sales_deliveries;         create policy sd_sel on sales_deliveries for select to authenticated using (
  has_perm('sales.delivery','view') and (has_perm('sales','view') or has_perm('sales.delivery','create') or driver_id = auth.uid() or driver_id is null));
drop policy if exists sdl_sel on sales_delivery_lines;    create policy sdl_sel on sales_delivery_lines for select to authenticated using (
  exists (select 1 from sales_deliveries d where d.id = delivery_id));

-- Ảnh xác nhận giao hàng (lái xe chụp trên điện thoại): <uid>/<delivery_id>/<file>
insert into storage.buckets(id, name, public) values ('delivery-photos','delivery-photos',false) on conflict (id) do nothing;
drop policy if exists delivery_photos_read on storage.objects;
create policy delivery_photos_read on storage.objects for select to authenticated using (bucket_id = 'delivery-photos' and has_perm('sales.delivery','view'));
drop policy if exists delivery_photos_insert on storage.objects;
create policy delivery_photos_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'delivery-photos' and has_perm('sales.delivery','update') and split_part(name,'/',1) = auth.uid()::text);

-- ============ 11. View hiển thị (che giá theo sales.prices) ============
-- Các view dưới chạy quyền chủ sở hữu (không security_invoker) và tự lọc theo has_perm như partners_v.
drop view if exists sales_leads_v;
create view sales_leads_v as
select l.id, l.code, l.source, l.source_ref, l.customer_id, coalesce(c.name, l.customer_name) as customer_name, (l.customer_id is not null) as customer_known,
  l.contact_name, l.phone, l.email, l.address, l.title, l.product_id, p.code as product_code, p.name as product_name, l.qty, l.specs, l.requirement,
  l.expected_date, case when sales_can_price() then l.estimated_value end as estimated_value,
  l.owner_id, o.full_name as owner_name, l.respond_by, l.status, l.lost_reason, l.project_id, pj.code as project_code,
  l.won_at, l.closed_at, l.created_at, l.updated_at,
  (l.status in ('new','quoting') and l.respond_by < (now() at time zone 'Asia/Ho_Chi_Minh')::date) as overdue,
  (select count(*) from sales_quotes q where q.lead_id = l.id and q.status <> 'superseded') as quote_count,
  (select max(a.at) from sales_lead_activities a where a.lead_id = l.id) as last_activity_at
from sales_leads l
left join partners c on c.id = l.customer_id
left join products p on p.id = l.product_id
left join profiles o on o.id = l.owner_id
left join projects pj on pj.id = l.project_id
where has_perm('sales','view');

drop view if exists sales_quotes_v;
create view sales_quotes_v as
select q.id, q.code, q.root_id, q.prev_id, q.version, q.lead_id, ld.code as lead_code, q.customer_id, c.name as customer_name,
  q.project_id, pj.code as project_code, q.title, q.contact_name, q.quote_date, q.valid_until, q.delivery_days, q.delivery_terms,
  q.payment_terms, q.warranty, q.note, q.status, q.needs_approval, q.approval_hits, q.submitted_at, q.approved_at, ap.full_name as approved_by_name,
  q.reject_reason, q.sent_at, q.won_at, q.lost_reason, q.owner_id, ow.full_name as owner_name, q.created_at, q.updated_at, q.erp_name, q.erp_error,
  case when sales_can_price() then q.subtotal end as subtotal,
  case when sales_can_price() then q.vat_total end as vat_total,
  case when sales_can_price() then q.total end as total,
  (q.status in ('approved','sent') and q.valid_until < (now() at time zone 'Asia/Ho_Chi_Minh')::date) as expired,
  (select count(*) from sales_quote_lines l where l.quote_id = q.id) as line_count
from sales_quotes q
left join sales_leads ld on ld.id = q.lead_id
left join partners c on c.id = q.customer_id
left join projects pj on pj.id = q.project_id
left join profiles ap on ap.id = q.approved_by
left join profiles ow on ow.id = q.owner_id
where has_perm('sales','view');

drop view if exists sales_contracts_v;
create view sales_contracts_v as
select c.id, c.code, c.title, c.customer_id, cu.name as customer_name, c.kind, c.status, c.valid_from, c.valid_to, c.file_path,
  c.quote_id, q.code as quote_code, c.lead_id, c.project_id, pj.code as project_code, c.signed_date, c.delivery_date, c.delivery_terms,
  c.payment_terms_text, c.warranty, c.note, c.owner_id, ow.full_name as owner_name, c.submitted_at, c.reject_reason, c.approval_hits,
  c.approved_by, ap.full_name as approved_by_name, c.approved_at, c.activated_at, c.created_by, cr.full_name as created_by_name, c.created_at, c.updated_at,
  case when sales_can_price() then c.value end as value,
  case when sales_can_price() then c.subtotal end as subtotal,
  case when sales_can_price() then c.vat_total end as vat_total,
  case when sales_can_price() then (select coalesce(sum(o.total), 0) from sales_orders o where o.contract_id = c.id and o.status <> 'cancelled') end as ordered_value,
  (select so.id from sales_orders so where so.contract_id = c.id order by so.created_at limit 1) as sales_order_id,
  (select so.code from sales_orders so where so.contract_id = c.id order by so.created_at limit 1) as sales_order_code,
  (select count(*) from sales_contract_amendments a where a.contract_id = c.id and a.status = 'approved') as amendment_count,
  (select count(*) from sales_contract_amendments a where a.contract_id = c.id and a.status = 'pending') as amendment_pending,
  (c.status = 'active' and c.valid_to is not null and c.valid_to <= (now() at time zone 'Asia/Ho_Chi_Minh')::date + 30) as expiring_soon
from sales_contracts c
left join partners cu on cu.id = c.customer_id
left join sales_quotes q on q.id = c.quote_id
left join projects pj on pj.id = c.project_id
left join profiles ow on ow.id = c.owner_id
left join profiles ap on ap.id = c.approved_by
left join profiles cr on cr.id = c.created_by
where has_perm('sales','view');

drop view if exists sales_orders_v;
create view sales_orders_v as
select o.id, o.code, o.contract_id, ct.code as contract_code, o.customer_id, cu.name as customer_name, o.project_id, pj.code as project_code,
  o.order_date, o.due_date, o.status, o.note, o.delivery_terms, o.ship_to, o.erp_name, o.erp_status, o.erp_error, o.created_at,
  case when sales_can_price() then o.subtotal end as subtotal,
  case when sales_can_price() then o.vat_total end as vat_total,
  case when sales_can_price() then o.total end as total,
  (select coalesce(sum(l.qty), 0) from sales_order_lines l where l.order_id = o.id) as qty_total,
  (select coalesce(sum(l.delivered_qty), 0) from sales_order_lines l where l.order_id = o.id) as delivered_total
from sales_orders o
left join sales_contracts ct on ct.id = o.contract_id
left join partners cu on cu.id = o.customer_id
left join projects pj on pj.id = o.project_id
where has_perm('sales','view') or has_perm('sales.delivery','create');

-- Phiếu giao không có cột giá → mọi người có sales.delivery xem được; lái xe chỉ chuyến của mình
drop view if exists sales_deliveries_v;
create view sales_deliveries_v as
select d.*, so.code as sales_order_code, cu.name as customer_name, pj.code as project_code, w.code as warehouse_code, w.name as warehouse_name,
  dr.full_name as driver_name, cr.full_name as created_by_name,
  (select coalesce(sum(l.qty), 0) from sales_delivery_lines l where l.delivery_id = d.id) as qty_total
from sales_deliveries d
left join sales_orders so on so.id = d.sales_order_id
left join partners cu on cu.id = d.customer_id
left join projects pj on pj.id = d.project_id
left join warehouses w on w.id = d.warehouse_id
left join profiles dr on dr.id = d.driver_id
left join profiles cr on cr.id = d.created_by
where has_perm('sales.delivery','view')
  and (has_perm('sales','view') or has_perm('sales.delivery','create') or d.driver_id = auth.uid() or d.driver_id is null);

grant select on sales_leads_v, sales_quotes_v, sales_contracts_v, sales_orders_v, sales_deliveries_v to authenticated;
revoke all on sales_leads_v, sales_quotes_v, sales_contracts_v, sales_orders_v, sales_deliveries_v from anon;
