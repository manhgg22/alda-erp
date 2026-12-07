-- 0003 — Kho: phiếu nhập / xuất / điều chuyển, sổ kho, kiểm kê, tồn kho, truy xuất

-- Phiếu kho (header). Số phiếu tự sinh: PN (nhập), PX (xuất), DC (điều chuyển)
create table if not exists stock_docs (
  id uuid primary key default gen_random_uuid(),
  doc_no text unique,
  doc_type text not null check (doc_type in ('receipt','issue','transfer')),
  doc_date date not null default (now() at time zone 'Asia/Ho_Chi_Minh')::date,
  from_warehouse_id uuid references warehouses(id),   -- bên giao (kho)
  to_warehouse_id uuid references warehouses(id),     -- bên nhận (kho)
  partner_id uuid references partners(id),            -- bên giao/nhận ngoài (NCC, khách)
  project_id uuid,                                    -- FK thêm ở 0005
  po_id uuid,                                         -- FK thêm ở 0004 (nhập theo PO)
  reason text,                                        -- lý do
  giver_name text,                                    -- người giao
  receiver_name text,                                 -- người nhận
  status text not null default 'draft'
    check (status in ('draft','posted','in_transit','cancelled')),
  note text,
  created_by uuid default auth.uid() references profiles(id),
  created_at timestamptz not null default now(),
  posted_at timestamptz
);

create table if not exists stock_doc_lines (
  id uuid primary key default gen_random_uuid(),
  doc_id uuid not null references stock_docs(id) on delete cascade,
  material_id uuid not null references materials(id),
  qty numeric not null check (qty > 0),
  lot_no text, serial_no text, heat_no text,          -- truy xuất
  from_bin_id uuid references bin_locations(id),
  to_bin_id uuid references bin_locations(id),
  note text
);

-- Sổ kho: mỗi dòng là một biến động đã ghi sổ (+ nhập, − xuất)
create table if not exists stock_ledger (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  doc_id uuid references stock_docs(id),
  doc_line_id uuid references stock_doc_lines(id),
  source text not null,                               -- receipt/issue/transfer/stocktake
  material_id uuid not null references materials(id),
  warehouse_id uuid not null references warehouses(id),
  bin_id uuid references bin_locations(id),
  qty numeric not null,                               -- dương = vào, âm = ra
  lot_no text, serial_no text, heat_no text
);
create index if not exists stock_ledger_mat_idx on stock_ledger(material_id, warehouse_id);
create index if not exists stock_ledger_lot_idx on stock_ledger(lot_no, serial_no, heat_no);

-- Số phiếu tự sinh
create or replace function stock_docs_number() returns trigger language plpgsql as $$
begin
  if new.doc_no is null then
    new.doc_no := next_doc_no(case new.doc_type when 'receipt' then 'PN'
                                                when 'issue' then 'PX' else 'DC' end);
  end if;
  return new;
end $$;
drop trigger if exists trg_stock_docs_number on stock_docs;
create trigger trg_stock_docs_number before insert on stock_docs
for each row execute function stock_docs_number();

-- Ghi sổ phiếu: kiểm tồn khi xuất, sinh dòng sổ kho, chuyển trạng thái
create or replace function post_stock_doc(p_doc uuid) returns void
language plpgsql security definer set search_path = public as $$
declare d stock_docs; l stock_doc_lines; on_hand numeric;
begin
  select * into d from stock_docs where id = p_doc for update;
  if d.id is null then raise exception 'Không tìm thấy phiếu'; end if;
  if d.status not in ('draft','in_transit') then raise exception 'Phiếu đã ghi sổ hoặc đã huỷ'; end if;
  if not (has_perm('warehouse','edit') or has_perm('warehouse','approve')) then
    raise exception 'Không có quyền ghi sổ phiếu kho';
  end if;

  for l in select * from stock_doc_lines where doc_id = p_doc loop
    if d.doc_type in ('issue','transfer') then
      select coalesce(sum(qty),0) into on_hand from stock_ledger
       where material_id = l.material_id and warehouse_id = d.from_warehouse_id;
      if on_hand < l.qty then
        raise exception 'Không đủ tồn cho vật tư % (còn %, cần %)', l.material_id, on_hand, l.qty;
      end if;
      insert into stock_ledger(doc_id, doc_line_id, source, material_id, warehouse_id, bin_id, qty, lot_no, serial_no, heat_no)
      values (d.id, l.id, d.doc_type, l.material_id, d.from_warehouse_id, l.from_bin_id, -l.qty, l.lot_no, l.serial_no, l.heat_no);
    end if;
    if d.doc_type in ('receipt','transfer') then
      insert into stock_ledger(doc_id, doc_line_id, source, material_id, warehouse_id, bin_id, qty, lot_no, serial_no, heat_no)
      values (d.id, l.id, d.doc_type, l.material_id, d.to_warehouse_id, l.to_bin_id, l.qty, l.lot_no, l.serial_no, l.heat_no);
    end if;
  end loop;

  update stock_docs set status = 'posted', posted_at = now() where id = p_doc;
end $$;

-- Kiểm kê
create table if not exists stocktakes (
  id uuid primary key default gen_random_uuid(),
  doc_no text unique,                                 -- PK-2612-0001
  doc_date date not null default (now() at time zone 'Asia/Ho_Chi_Minh')::date,
  warehouse_id uuid not null references warehouses(id),
  counter_name text,                                  -- người kiểm
  note text,
  status text not null default 'draft' check (status in ('draft','counting','closed','cancelled')),
  created_by uuid default auth.uid() references profiles(id),
  created_at timestamptz not null default now(),
  closed_at timestamptz
);

create table if not exists stocktake_lines (
  id uuid primary key default gen_random_uuid(),
  stocktake_id uuid not null references stocktakes(id) on delete cascade,
  material_id uuid not null references materials(id),
  bin_id uuid references bin_locations(id),
  system_qty numeric not null default 0,              -- tồn sổ sách lúc tạo
  counted_qty numeric,                                -- số đếm thực tế
  note text
);

create or replace function stocktakes_number() returns trigger language plpgsql as $$
begin
  if new.doc_no is null then new.doc_no := next_doc_no('PK'); end if;
  return new;
end $$;
drop trigger if exists trg_stocktakes_number on stocktakes;
create trigger trg_stocktakes_number before insert on stocktakes
for each row execute function stocktakes_number();

-- Chốt kiểm kê: ghi chênh lệch vào sổ kho
create or replace function close_stocktake(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s stocktakes; l stocktake_lines;
begin
  select * into s from stocktakes where id = p_id for update;
  if s.status in ('closed','cancelled') then raise exception 'Phiếu kiểm kê đã chốt/huỷ'; end if;
  if not has_perm('warehouse','approve') and not has_perm('warehouse','edit') then
    raise exception 'Không có quyền chốt kiểm kê';
  end if;
  for l in select * from stocktake_lines where stocktake_id = p_id and counted_qty is not null loop
    if l.counted_qty <> l.system_qty then
      insert into stock_ledger(source, material_id, warehouse_id, bin_id, qty)
      values ('stocktake', l.material_id, s.warehouse_id, l.bin_id, l.counted_qty - l.system_qty);
    end if;
  end loop;
  update stocktakes set status = 'closed', closed_at = now() where id = p_id;
end $$;

-- Tồn kho hiện tại (theo vật tư × kho)
create or replace view v_stock_balances with (security_invoker = true) as
select m.id as material_id, m.code, m.name, m.min_stock, m.category_id, m.kind,
       u.code as unit, w.id as warehouse_id, w.name as warehouse,
       coalesce(sum(sl.qty), 0) as on_hand,
       coalesce((select sum(dl.qty) from stock_doc_lines dl join stock_docs d on d.id = dl.doc_id
                  where dl.material_id = m.id and d.from_warehouse_id = w.id
                    and d.doc_type in ('issue','transfer') and d.status = 'draft'), 0) as pending_out,
       case when coalesce(sum(sl.qty),0) <= 0 then 'out'
            when coalesce(sum(sl.qty),0) < m.min_stock then 'low'
            else 'ok' end as stock_status
from materials m
cross join warehouses w
left join units u on u.id = m.unit_id
left join stock_ledger sl on sl.material_id = m.id and sl.warehouse_id = w.id
group by m.id, u.code, w.id;

-- Nhập – xuất – tồn theo kỳ
create or replace function stock_movement_report(p_from date, p_to date)
returns table(material_id uuid, code text, name text, warehouse text,
              opening numeric, qty_in numeric, qty_out numeric, closing numeric)
language sql stable security invoker set search_path = public as $$
  select m.id, m.code, m.name, w.name,
    coalesce(sum(sl.qty) filter (where sl.at::date < p_from), 0),
    coalesce(sum(sl.qty) filter (where sl.at::date between p_from and p_to and sl.qty > 0), 0),
    coalesce(-sum(sl.qty) filter (where sl.at::date between p_from and p_to and sl.qty < 0), 0),
    coalesce(sum(sl.qty) filter (where sl.at::date <= p_to), 0)
  from stock_ledger sl join materials m on m.id = sl.material_id join warehouses w on w.id = sl.warehouse_id
  group by m.id, w.name;
$$;

-- Truy xuất nguồn gốc: dòng thời gian theo vật tư / lô / serial / heat
create or replace view v_trace with (security_invoker = true) as
select sl.at, sl.source, sl.qty, sl.lot_no, sl.serial_no, sl.heat_no,
       m.id as material_id, m.code as material_code, m.name as material_name,
       w.name as warehouse, d.doc_no, d.reason, d.partner_id, d.project_id
from stock_ledger sl
join materials m on m.id = sl.material_id
join warehouses w on w.id = sl.warehouse_id
left join stock_docs d on d.id = sl.doc_id;
