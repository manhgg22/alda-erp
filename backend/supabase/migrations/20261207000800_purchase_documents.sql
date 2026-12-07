alter table quotations
  add column supplier_quote_no text,
  add column lead_time_days integer check (lead_time_days >= 0),
  add column payment_terms text,
  add column delivery_terms text,
  add column contact_name text,
  add column attachments jsonb not null default '[]',
  add column updated_at timestamptz not null default now();
alter table quotation_lines
  add column unit text,
  add column tax_rate numeric not null default 0 check (tax_rate between 0 and 100),
  add column note text,
  add column position integer not null default 0;
alter table purchase_orders
  add column payment_terms text,
  add column delivery_address text,
  add column updated_at timestamptz not null default now();
alter table po_lines add column unit text, add column note text,
  add column position integer not null default 0;

-- All writes go through transactional document RPCs. Raw price columns are private.
revoke insert, update, delete on quotations, quotation_lines, purchase_orders, po_lines from authenticated, anon;
revoke select on quotations, quotation_lines, purchase_orders, po_lines from authenticated, anon;
grant select(id,code,pr_id,supplier_id,quote_date,valid_until,status,note,created_by,created_at,
  supplier_quote_no,lead_time_days,payment_terms,delivery_terms,contact_name,updated_at) on quotations to authenticated;
grant select(id,quotation_id,pr_line_id,material_id,description,qty,lead_time_days,unit,note,position) on quotation_lines to authenticated;
grant select(id,code,supplier_id,quotation_id,warehouse_id,order_date,expected_date,status,note,
  created_by,approved_by,created_at,submitted_at,approved_at,payment_terms,delivery_address,updated_at) on purchase_orders to authenticated;
grant select(id,po_id,pr_line_id,material_id,description,qty,received_qty,unit,note,position) on po_lines to authenticated;

create view quotations_v as
select q.id,q.code,q.pr_id,q.supplier_id,q.quote_date,q.valid_until,q.status,q.note,q.created_by,q.created_at,
  q.supplier_quote_no,q.lead_time_days,q.payment_terms,q.delivery_terms,q.contact_name,q.updated_at,
  case when has_perm('prices','view') then q.total end as total,
  s.name as supplier_name,r.code as pr_code,
  (select count(*) from quotation_lines l where l.quotation_id=q.id) as line_count,
  case when has_perm('prices','view') then jsonb_array_length(q.attachments) end as attachment_count
from quotations q join partners s on s.id=q.supplier_id left join purchase_requests r on r.id=q.pr_id
where auth.uid() is not null and has_perm('purchasing','view');
create view purchase_orders_v as
select p.id,p.code,p.supplier_id,p.quotation_id,p.warehouse_id,p.order_date,p.expected_date,p.status,p.note,
  p.created_by,p.approved_by,p.created_at,p.submitted_at,p.approved_at,p.payment_terms,p.delivery_address,p.updated_at,
  case when has_perm('prices','view') then p.total end as total,s.name as supplier_name,w.name as warehouse_name,
  coalesce((select round(100*sum(least(l.received_qty,l.qty))/nullif(sum(l.qty),0)) from po_lines l where l.po_id=p.id),0) as progress_pct
from purchase_orders p join partners s on s.id=p.supplier_id left join warehouses w on w.id=p.warehouse_id
where auth.uid() is not null and has_perm('purchasing','view');
grant select on quotations_v,purchase_orders_v to authenticated;
revoke all on quotations_v,purchase_orders_v from anon;

create function purchase_document_get(p_kind text,p_id uuid) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare head jsonb; lines jsonb; prices boolean := has_perm('prices','view');
begin
  if auth.uid() is null or not has_perm('purchasing','view') then raise exception 'Purchase document access denied'; end if;
  if p_kind='quote' then
    select to_jsonb(q) into head from quotations q where id=p_id;
    select coalesce(jsonb_agg(to_jsonb(l)||jsonb_build_object('material_name',m.name,'material_code',m.code,'material_unit',u.code) order by l.position,l.id),'[]')
      into lines from quotation_lines l left join materials m on m.id=l.material_id left join units u on u.id=m.unit_id where l.quotation_id=p_id;
  elsif p_kind='po' then
    select to_jsonb(p) into head from purchase_orders p where id=p_id;
    select coalesce(jsonb_agg(to_jsonb(l)||jsonb_build_object('material_name',m.name,'material_code',m.code,'material_unit',u.code) order by l.position,l.id),'[]')
      into lines from po_lines l left join materials m on m.id=l.material_id left join units u on u.id=m.unit_id where l.po_id=p_id;
  else raise exception 'Invalid purchase document kind'; end if;
  if head is null then raise exception 'Purchase document not found'; end if;
  if not prices then
    head := (head-'total'-'attachments')||jsonb_build_object('total',null,'attachments','[]'::jsonb);
    select coalesce(jsonb_agg((x-'unit_price'-'tax_rate')||jsonb_build_object('unit_price',null,'tax_rate',null)),'[]') into lines from jsonb_array_elements(lines) x;
  end if;
  return jsonb_build_object('head',head,'lines',lines);
end $$;

create function save_purchase_document(p_kind text,p_id uuid,p_head jsonb,p_lines jsonb,
  p_expected_updated_at timestamptz default null,p_submit boolean default false) returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  head_table text; line_table text; parent_key text; doc jsonb; existed boolean; is_new boolean;
  line jsonb; line_id uuid; seen uuid[]:='{}'; qty numeric; price numeric; tax numeric; subtotal numeric:=0; tax_total numeric:=0;
  mid uuid; prid uuid; supplier uuid; line_position integer:=0; f jsonb; linked_pr uuid;
begin
  if p_kind not in ('quote','po') or p_kind is null then raise exception 'Invalid purchase document kind'; end if;
  if auth.uid() is null or not has_perm('purchasing','view') or not has_perm('prices','view') then raise exception 'Purchase document write denied'; end if;
  if p_id is null or jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'Invalid document payload'; end if;
  if jsonb_array_length(p_lines)=0 then raise exception 'Document requires at least one line'; end if;
  supplier := nullif(p_head->>'supplier_id','')::uuid;
  if not exists(select 1 from partners where id=supplier and kind in ('supplier','both') and active) then raise exception 'Choose an active supplier'; end if;
  if p_kind='po' and not exists(select 1 from warehouses where id=nullif(p_head->>'warehouse_id','')::uuid and active) then raise exception 'Receiving warehouse required'; end if;
  if p_kind='quote' and p_submit then raise exception 'Quotations do not use PO submission'; end if;
  head_table := case when p_kind='quote' then 'quotations' else 'purchase_orders' end;
  line_table := case when p_kind='quote' then 'quotation_lines' else 'po_lines' end;
  parent_key := case when p_kind='quote' then 'quotation_id' else 'po_id' end;
  -- Serialize creation retries as well as concurrent edits of an existing document.
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,0));
  execute format('select to_jsonb(h) from %I h where id=$1 for update',head_table) into doc using p_id;
  existed := doc is not null; is_new := not existed;
  if is_new then
    if not has_perm('purchasing','create') then raise exception 'Purchase creation denied'; end if;
    execute format('insert into %I(id,supplier_id,created_by) values($1,$2,$3) returning to_jsonb(%I)',head_table,head_table) into doc using p_id,supplier,auth.uid();
  else
    if not has_perm('purchasing','edit') then raise exception 'Purchase editing denied'; end if;
    if p_expected_updated_at is null or (doc->>'updated_at')::timestamptz<>p_expected_updated_at then raise exception 'Document changed in another session. Reload before saving.'; end if;
  end if;
  if (p_kind='po' and doc->>'status'<>'draft') or (p_kind='quote' and doc->>'status' not in ('draft','received')) then raise exception 'Document is not editable'; end if;
  linked_pr := nullif(p_head->>'pr_id','')::uuid;
  if linked_pr is not null and not exists(select 1 from purchase_requests where id=linked_pr and status in ('draft','pending','approved','ordering')) then raise exception 'Linked PR is not open'; end if;
  for line in select value from jsonb_array_elements(p_lines) loop
    line_id := coalesce(nullif(line->>'id','')::uuid,gen_random_uuid());
    if line_id=any(seen) then raise exception 'Duplicate line identifier'; end if;
    execute format('select exists(select 1 from %I where id=$1 and %I<>$2)',line_table,parent_key) into existed using line_id,p_id;
    if existed then raise exception 'Line belongs to another document'; end if;
    seen := array_append(seen,line_id);
    qty := (line->>'qty')::numeric; price := coalesce(nullif(line->>'unit_price','')::numeric,0); tax := coalesce(nullif(line->>'tax_rate','')::numeric,0);
    if qty is null or qty<=0 or qty::text in ('NaN','Infinity','-Infinity') or price<0 or price::text in ('NaN','Infinity','-Infinity') or tax<0 or tax>100 or tax::text='NaN' then raise exception 'Invalid quantity, unit price or tax'; end if;
    mid := nullif(line->>'material_id','')::uuid; prid := nullif(line->>'pr_line_id','')::uuid;
    if mid is null and nullif(trim(line->>'description'),'') is null then raise exception 'Material or description required'; end if;
    if prid is not null and not exists(select 1 from pr_lines l join purchase_requests r on r.id=l.pr_id where l.id=prid
      and l.material_id is not distinct from mid and (p_kind='po' and r.status in ('approved','ordering') or p_kind='quote' and r.id=linked_pr)) then raise exception 'Invalid linked PR line'; end if;
    execute format('insert into %I(id,%I,material_id,pr_line_id,description,unit,qty,unit_price,tax_rate,note,position)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict(id) do update set material_id=excluded.material_id,
      pr_line_id=excluded.pr_line_id,description=excluded.description,unit=excluded.unit,qty=excluded.qty,
      unit_price=excluded.unit_price,tax_rate=excluded.tax_rate,note=excluded.note,position=excluded.position',line_table,parent_key)
      using line_id,p_id,mid,prid,nullif(trim(line->>'description'),''),line->>'unit',qty,price,tax,line->>'note',line_position;
    line_position := line_position+1; subtotal := subtotal+qty*price; tax_total := tax_total+qty*price*tax/100;
  end loop;
  execute format('delete from %I where %I=$1 and not(id=any($2))',line_table,parent_key) using p_id,seen;
  if p_kind='quote' then
    if jsonb_typeof(coalesce(p_head->'attachments','[]'))<>'array' then raise exception 'Invalid attachments'; end if;
    for f in select value from jsonb_array_elements(coalesce(p_head->'attachments','[]')) loop
      if not exists(select 1 from storage.objects o where o.bucket_id='quotation-files' and o.name=f->>'path')
        or not ((f->>'path' like auth.uid()::text||'/'||p_id::text||'/%') or exists(select 1 from jsonb_array_elements(doc->'attachments') old where old->>'path'=f->>'path')) then raise exception 'Invalid quotation attachment'; end if;
    end loop;
    update quotations set supplier_id=supplier,pr_id=linked_pr,
      supplier_quote_no=p_head->>'supplier_quote_no',quote_date=coalesce(nullif(p_head->>'quote_date','')::date,current_date),
      valid_until=nullif(p_head->>'valid_until','')::date,lead_time_days=nullif(p_head->>'lead_time_days','')::integer,
      payment_terms=p_head->>'payment_terms',delivery_terms=p_head->>'delivery_terms',contact_name=p_head->>'contact_name',
      note=p_head->>'note',attachments=coalesce(p_head->'attachments','[]'),total=subtotal+tax_total,status='received',updated_at=clock_timestamp()
      where id=p_id returning to_jsonb(quotations) into doc;
  else
    update purchase_orders set supplier_id=supplier,warehouse_id=(p_head->>'warehouse_id')::uuid,
      order_date=coalesce(nullif(p_head->>'order_date','')::date,current_date),expected_date=nullif(p_head->>'expected_date','')::date,
      payment_terms=p_head->>'payment_terms',delivery_address=p_head->>'delivery_address',note=p_head->>'note',
      total=subtotal+tax_total,status=case when p_submit then 'pending' else 'draft' end,
      submitted_at=case when p_submit then now() else submitted_at end,updated_at=clock_timestamp()
      where id=p_id returning to_jsonb(purchase_orders) into doc;
    if p_submit then
      perform notify(p.id,'PO chờ duyệt',doc->>'code','/purchasing?tab=po&document='||p_id) from profiles p where p.active and (p.role_id='admin' or exists(
        select 1 from role_permissions rp where rp.role_id=p.role_id and permission_module(rp.module)='purchasing' and rp.action='approve' and rp.allowed));
    end if;
  end if;
  return doc;
end $$;

revoke all on function purchase_document_get(text,uuid),save_purchase_document(text,uuid,jsonb,jsonb,timestamptz,boolean) from public,anon;
grant execute on function purchase_document_get(text,uuid),save_purchase_document(text,uuid,jsonb,jsonb,timestamptz,boolean) to authenticated;

insert into storage.buckets(id,name,public) values('quotation-files','quotation-files',false) on conflict(id) do nothing;
create policy quotation_files_read on storage.objects for select to authenticated using (bucket_id='quotation-files' and has_perm('purchasing','view') and has_perm('prices','view') and
  (split_part(name,'/',1)=auth.uid()::text or exists(select 1 from quotations q cross join lateral jsonb_array_elements(q.attachments) f where f->>'path'=name)));
create policy quotation_files_insert on storage.objects for insert to authenticated with check (bucket_id='quotation-files' and split_part(name,'/',1)=auth.uid()::text
  and has_perm('purchasing','create') and has_perm('prices','view'));
create policy quotation_files_delete on storage.objects for delete to authenticated using (bucket_id='quotation-files' and split_part(name,'/',1)=auth.uid()::text
  and has_perm('purchasing','create') and has_perm('prices','view') and not exists(select 1 from quotations q cross join lateral jsonb_array_elements(q.attachments) f where f->>'path'=name));
