alter table quotation_lines alter column qty drop not null, alter column unit_price drop not null;
alter table quotation_lines drop constraint quotation_lines_qty_check;
alter table quotation_lines add constraint quotation_lines_qty_check check(qty is null or qty>=0);
create table quotation_pr_links (
  quotation_id uuid not null references quotations(id) on delete cascade,
  pr_id uuid not null references purchase_requests(id), primary key(quotation_id,pr_id)
);
insert into quotation_pr_links select id,pr_id from quotations where pr_id is not null;
alter table quotation_pr_links enable row level security;
create policy quotation_pr_read on quotation_pr_links for select to authenticated using(has_perm('purchasing','view') and has_perm('prices','view'));
revoke insert,update,delete on quotation_pr_links from authenticated,anon;
create or replace function save_purchase_document(p_kind text,p_id uuid,p_head jsonb,p_lines jsonb,
  p_expected_updated_at timestamptz default null,p_submit boolean default false) returns jsonb
language plpgsql security definer set search_path=public as $$
declare
  head_table text; line_table text; parent_key text; doc jsonb; existed boolean; is_new boolean;
  line jsonb; line_id uuid; seen uuid[]:='{}'; qty numeric; price numeric; tax numeric; subtotal numeric:=0; tax_total numeric:=0;
  mid uuid; prid uuid; supplier uuid; line_position integer:=0; f jsonb; linked_pr uuid; linked_pr_ids uuid[];
begin
  if p_kind not in ('quote','po') or p_kind is null then raise exception 'Invalid purchase document kind'; end if;
  if auth.uid() is null or not has_perm('purchasing','view') or not has_perm('prices','view') then raise exception 'Purchase document write denied'; end if;
  if p_id is null or jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'Invalid document payload'; end if;
  if p_kind='po' and jsonb_array_length(p_lines)=0 then raise exception 'Document requires at least one line'; end if;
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
  if (p_kind='po' and doc->>'status' not in ('draft','rejected')) or (p_kind='quote' and doc->>'status' not in ('draft','received')) then raise exception 'Document is not editable'; end if;
  select coalesce(array_agg(distinct v::uuid),'{}') into linked_pr_ids from jsonb_array_elements_text(coalesce(p_head->'pr_ids',case when nullif(p_head->>'pr_id','') is null then '[]'::jsonb else jsonb_build_array(p_head->>'pr_id') end)) v;
  linked_pr := linked_pr_ids[1];
  if exists(select 1 from unnest(linked_pr_ids) pid where not exists(select 1 from purchase_requests r where r.id=pid and r.status in ('draft','pending','approved','ordering'))) then raise exception 'Linked PR is not open'; end if;
  if linked_pr is not null and not exists(select 1 from purchase_requests where id=linked_pr and status in ('draft','pending','approved','ordering')) then raise exception 'Linked PR is not open'; end if;
  for line in select value from jsonb_array_elements(p_lines) loop
    line_id := coalesce(nullif(line->>'id','')::uuid,gen_random_uuid());
    if line_id=any(seen) then raise exception 'Duplicate line identifier'; end if;
    execute format('select exists(select 1 from %I where id=$1 and %I<>$2)',line_table,parent_key) into existed using line_id,p_id;
    if existed then raise exception 'Line belongs to another document'; end if;
    seen := array_append(seen,line_id);
    qty := (line->>'qty')::numeric; price := nullif(line->>'unit_price','')::numeric;
    if p_kind='po' then price:=coalesce(price,0); end if; tax := coalesce(nullif(line->>'tax_rate','')::numeric,0);
    if (p_kind='po' and (qty is null or qty<=0)) or (p_kind='quote' and qty<0) or qty::text in ('NaN','Infinity','-Infinity') or price<0 or price::text in ('NaN','Infinity','-Infinity') or tax<0 or tax>100 or tax::text='NaN' then raise exception 'Invalid quantity, unit price or tax'; end if;
    mid := nullif(line->>'material_id','')::uuid; prid := nullif(line->>'pr_line_id','')::uuid;
    if mid is null and nullif(trim(line->>'description'),'') is null then raise exception 'Material or description required'; end if;
    if prid is not null and not exists(select 1 from pr_lines l join purchase_requests r on r.id=l.pr_id where l.id=prid
      and l.material_id is not distinct from mid and (p_kind='po' and r.status in ('approved','ordering') or p_kind='quote' and r.id=any(linked_pr_ids))) then raise exception 'Invalid linked PR line'; end if;
    execute format('insert into %I(id,%I,material_id,pr_line_id,description,unit,qty,unit_price,tax_rate,note,position)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict(id) do update set material_id=excluded.material_id,
      pr_line_id=excluded.pr_line_id,description=excluded.description,unit=excluded.unit,qty=excluded.qty,
      unit_price=excluded.unit_price,tax_rate=excluded.tax_rate,note=excluded.note,position=excluded.position',line_table,parent_key)
      using line_id,p_id,mid,prid,nullif(trim(line->>'description'),''),line->>'unit',qty,price,tax,line->>'note',line_position;
    line_position := line_position+1; subtotal := subtotal+coalesce(qty,0)*coalesce(price,0); tax_total := tax_total+coalesce(qty,0)*coalesce(price,0)*tax/100;
  end loop;
  execute format('delete from %I where %I=$1 and not(id=any($2))',line_table,parent_key) using p_id,seen;
  if p_kind='quote' then
    delete from quotation_pr_links where quotation_id=p_id;
    insert into quotation_pr_links(quotation_id,pr_id) select p_id,unnest(linked_pr_ids);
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
      total=subtotal+tax_total,status=case when p_submit then 'pending' else doc->>'status' end,
      submitted_at=case when p_submit then now() else submitted_at end,updated_at=clock_timestamp()
      where id=p_id returning to_jsonb(purchase_orders) into doc;
    if p_submit then
      perform notify(p.id,'PO chờ duyệt',doc->>'code','/purchasing?tab=po&document='||p_id) from profiles p where p.active and (p.role_id='admin' or exists(
        select 1 from role_permissions rp where rp.role_id=p.role_id and permission_module(rp.module)='purchasing' and rp.action='approve' and rp.allowed));
    end if;
  end if;
  return doc;
end $$;

