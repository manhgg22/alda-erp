alter table po_lines add column tax_rate numeric not null default 0 check(tax_rate between 0 and 100);
alter table purchase_requests add column submitted_at timestamptz;
alter table purchase_orders add column submitted_at timestamptz;
alter table purchase_orders add column approved_at timestamptz;
alter table projects add column start_date date;

create table material_reservations (
  id uuid primary key default gen_random_uuid(), project_id uuid not null references projects(id) on delete cascade,
  material_id uuid not null references materials(id), warehouse_id uuid not null references warehouses(id),
  qty numeric not null check(qty > 0), released_at timestamptz, created_at timestamptz not null default now()
);
select _std_policies('material_reservations','projects');
create table report_saved_views (
  id uuid primary key default gen_random_uuid(), user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  report_id text not null, name text not null check(length(trim(name)) > 0), configuration jsonb not null,
  unique(user_id,report_id,name)
);
alter table report_saved_views enable row level security;
create policy report_views_own on report_saved_views for all to authenticated using(user_id = auth.uid()) with check(user_id = auth.uid());

create function pr_submission_timestamp() returns trigger language plpgsql as $$
begin
  if new.status = 'pending' and old.status <> 'pending' then new.submitted_at := clock_timestamp(); end if;
  return new;
end;
$$;
create trigger pr_submission_time before update on purchase_requests for each row execute function pr_submission_timestamp();

create view report_po_base with (security_invoker = true) as
select p.*, s.name as supplier, w.name as warehouse,
  coalesce(l.ordered,p.total) as ordered_value, coalesce(l.tax,0) as tax_value,
  coalesce(l.ordered + l.tax,p.total) as total_value,
  coalesce(l.received,0) as received_value, coalesce(l.qty,0) as qty, coalesce(l.received_qty,0) as received_qty,
  (select max(d.posted_at) from stock_docs d where d.po_id = p.id and d.doc_type = 'receipt' and d.status = 'posted') as last_receipt_at
from purchase_orders p left join partners s on s.id = p.supplier_id left join warehouses w on w.id = p.warehouse_id
left join lateral(select sum(qty * unit_price) ordered, sum(qty * unit_price * tax_rate / 100) tax,
  sum(least(qty,received_qty) * unit_price) received, sum(qty) qty, sum(least(qty,received_qty)) received_qty
  from po_lines where po_id = p.id) l on true;
revoke all on report_po_base from anon, authenticated;

create function report_rows(p_id text, p_filters jsonb) returns setof jsonb
language plpgsql stable security definer set search_path = public as $$
declare date_from date := coalesce(nullif(p_filters->>'from','')::date, '-infinity'::date);
  date_to date := coalesce(nullif(p_filters->>'to','')::date, 'infinity'::date);
  supplier_id_filter uuid := nullif(p_filters->>'supplier','')::uuid;
  project_id_filter uuid := nullif(p_filters->>'project','')::uuid;
  category_id_filter uuid := nullif(p_filters->>'category','')::uuid;
  grouping text := coalesce(p_filters->>'group','supplier');
begin
  if not has_perm('reports','view') or not has_perm(case when p_id = 'project_short' then 'rpt_projects' else 'rpt_purchasing' end,'view') then
    raise exception 'Report access denied';
  end if;
  if p_id = 'spend' then
    if grouping not in ('supplier','material','category','month','project') then raise exception 'Invalid report grouping'; end if;
    return query with entries as (
      select p.id as po_id,
        case grouping when 'supplier' then coalesce(s.name,'—') when 'material' then coalesce(m.code || ' · ' || m.name,l.description,'—')
          when 'category' then coalesce(c.name,'—') when 'month' then to_char(p.order_date,'YYYY-MM')
          else coalesce(proj.code || ' · ' || proj.name,'Dự trữ kho') end as name,
        l.qty*l.unit_price*allocation.share ordered, l.qty*l.unit_price*l.tax_rate/100*allocation.share tax,
        least(l.qty,l.received_qty)*l.unit_price*allocation.share received
      from purchase_orders p join po_lines l on l.po_id = p.id left join partners s on s.id = p.supplier_id
      left join materials m on m.id = l.material_id left join material_categories c on c.id = m.category_id
      left join pr_lines pr on pr.id = l.pr_line_id
      cross join lateral (
        select a.project_id, least(a.qty/pr.qty,1) share from pr_line_allocations a where a.pr_line_id = pr.id
          and (grouping = 'project' or project_id_filter is not null)
        union all select null::uuid, case when grouping = 'project' then greatest(0,1-coalesce((select sum(a.qty)/pr.qty from pr_line_allocations a where a.pr_line_id = pr.id),0)) else 1 end
          where project_id_filter is null
      ) allocation left join projects proj on proj.id = allocation.project_id
      where p.status in ('approved','sent','partial','received') and p.order_date between date_from and date_to
        and (supplier_id_filter is null or p.supplier_id = supplier_id_filter)
        and (category_id_filter is null or m.category_id = category_id_filter)
        and (project_id_filter is null or allocation.project_id = project_id_filter) and allocation.share > 0
    ) select to_jsonb(x) from (select name,count(distinct po_id) po_count,sum(ordered) ordered,sum(tax) tax,
      sum(ordered+tax) total,sum(received) received,sum(ordered-received) outstanding from entries group by name) x;
  elsif p_id = 'po_status' then
    return query select to_jsonb(x) from (select p.id,p.code,p.supplier,p.warehouse,p.order_date,p.expected_date,p.status,
      p.total_value total,100*p.received_qty/nullif(p.qty,0) received_pct,p.received_value,
      greatest(0,p.ordered_value-p.received_value) outstanding,
      case when p.status in ('approved','sent','partial') then greatest(0,(now() at time zone 'Asia/Ho_Chi_Minh')::date-p.expected_date) else 0 end late_days
      from report_po_base p where p.order_date between date_from and date_to
        and (supplier_id_filter is null or p.supplier_id = supplier_id_filter)
        and (nullif(p_filters->>'status','') is null or p.status = p_filters->>'status')) x;
  elsif p_id = 'price_trend' then
    return query with prices as (
      select l.material_id,p.id,p.order_date,l.id line_id,l.unit_price,s.name supplier from po_lines l join purchase_orders p on p.id = l.po_id
      left join partners s on s.id = p.supplier_id where p.status in ('approved','sent','partial','received')
        and p.order_date between date_from and date_to and l.material_id is not null
        and (supplier_id_filter is null or p.supplier_id = supplier_id_filter)
    ), aggregate_prices as (
      select material_id,(array_agg(unit_price order by order_date,id,line_id))[1] first_price,
        (array_agg(order_date order by order_date,id,line_id))[1] first_date,
        (array_agg(unit_price order by order_date desc,id desc,line_id desc))[1] last_price,
        max(order_date) last_date,min(unit_price) min_price,
        (array_agg(supplier order by unit_price,order_date,id,line_id))[1] min_supplier,count(distinct id) purchases
      from prices group by material_id
    ) select to_jsonb(x) from (select a.*,m.code,m.name,u.code unit,100*(last_price-first_price)/nullif(first_price,0) pct
      from aggregate_prices a join materials m on m.id = a.material_id left join units u on u.id = m.unit_id) x;
  elsif p_id = 'supplier_perf' then
    return query select to_jsonb(x) from (select p.supplier,count(*) po_count,sum(p.ordered_value) total,
      avg(p.expected_date-p.order_date) planned_days,
      avg(extract(epoch from(p.last_receipt_at-p.order_date::timestamptz))/86400) actual_days,
      100.0*count(*) filter(where p.last_receipt_at::date <= p.expected_date)/nullif(count(*) filter(where p.last_receipt_at is not null and p.expected_date is not null),0) on_time_pct,
      100.0*count(*) filter(where p.qty > 0 and p.received_qty >= p.qty)/nullif(count(*),0) complete_pct
      from report_po_base p where p.status in ('approved','sent','partial','received') and p.order_date between date_from and date_to group by p.supplier_id,p.supplier) x;
  elsif p_id = 'cycle_time' then
    return query with documents as (
      select 'PR' kind,r.approved_by,r.submitted_at,r.approved_at,null::timestamptz received_at from purchase_requests r
        where r.approved_at is not null and r.submitted_at is not null
      union all select 'PO',p.approved_by,p.submitted_at,p.approved_at,p.last_receipt_at from report_po_base p
        where p.approved_at is not null and p.submitted_at is not null
    ) select to_jsonb(x) from (select case when grouping = 'approver' then coalesce(pr.full_name,'—') else d.kind end name,count(*) docs,
      avg(extract(epoch from(d.approved_at-d.submitted_at))/86400) approval_avg,
      max(extract(epoch from(d.approved_at-d.submitted_at))/86400) approval_max,
      avg(extract(epoch from(d.received_at-d.approved_at))/86400) receipt_avg
      from documents d left join profiles pr on pr.id = d.approved_by
      where d.submitted_at::date between date_from and date_to group by 1) x;
  elsif p_id = 'project_short' then
    return query select to_jsonb(x) from (
      select p.code || ' · ' || p.name project,m.code,m.name,u.code unit,n.required_qty required,n.issued_qty issued,
        coalesce(r.qty,0) reserved,coalesce(o.qty,0) purchasing,
        greatest(0,n.required_qty-n.issued_qty-coalesce(r.qty,0)-coalesce(o.qty,0)) short,o.expected_date,
        case when o.expected_date > p.start_date then 'Có' else 'Không' end late_risk
      from project_material_needs n join projects p on p.id = n.project_id join materials m on m.id = n.material_id left join units u on u.id = m.unit_id
      left join lateral(select sum(qty) qty from material_reservations where project_id = p.id and material_id = m.id and released_at is null) r on true
      left join lateral(select sum(greatest(0,l.qty-l.received_qty)*a.qty/pr.qty) qty,max(po.expected_date) expected_date
        from pr_line_allocations a join pr_lines pr on pr.id = a.pr_line_id join po_lines l on l.pr_line_id = pr.id
        join purchase_orders po on po.id = l.po_id where a.project_id = p.id and pr.material_id = m.id and po.status in ('approved','sent','partial')) o on true
      where (project_id_filter is null or p.id = project_id_filter)
        and (nullif(p_filters->>'status','') is null or case when p_filters->>'status' = 'active' then p.status not in ('done','cancelled') else p.status = p_filters->>'status' end)
    ) x where x.short > 0;
  else raise exception 'Unknown report';
  end if;
end;
$$;
revoke all on function report_rows(text,jsonb) from public,anon,authenticated;

create function report_run(p_id text,p_filters jsonb default '{}',p_page int default 0,p_size int default 50,
  p_sort text default 'name',p_dir text default 'desc',p_sum text[] default '{}') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare all_rows jsonb; page_rows jsonb; totals jsonb := '{}'; key text; result numeric;
begin
  if p_page < 0 or p_size < 1 or p_size > 10000 or p_dir not in ('asc','desc') then raise exception 'Invalid report paging'; end if;
  select coalesce(jsonb_agg(r),'[]') into all_rows from report_rows(p_id,p_filters) r;
  select coalesce(jsonb_agg(r),'[]') into page_rows from (
    select value r from jsonb_array_elements(all_rows)
    order by case when p_dir = 'asc' then nullif(value->p_sort,'null'::jsonb) end asc nulls last,
      case when p_dir = 'desc' then nullif(value->p_sort,'null'::jsonb) end desc nulls last,value::text
    offset p_page::bigint*p_size limit p_size
  ) page;
  foreach key in array p_sum loop
    select sum((value->>key)::numeric) into result from jsonb_array_elements(all_rows) where jsonb_typeof(value->key) = 'number';
    totals := totals || jsonb_build_object(key,result);
  end loop;
  return jsonb_build_object('rows',page_rows,'total',jsonb_array_length(all_rows),'totals',totals,'generated_at',now());
end;
$$;
revoke all on function report_run(text,jsonb,int,int,text,text,text[]) from public,anon;
grant execute on function report_run(text,jsonb,int,int,text,text,text[]) to authenticated;
