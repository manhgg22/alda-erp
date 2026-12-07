alter table purchase_orders add column selection_note text;

create function quote_compare(p_pr uuid) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare quotes jsonb; lines jsonb; cells jsonb;
begin
  if auth.uid() is null or not has_perm('purchasing','view') or not has_perm('prices','view') then raise exception 'Quotations are restricted to purchasing'; end if;
  if not exists(select 1 from purchase_requests where id=p_pr) then raise exception 'PR not found'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'code',q.code,'supplier_id',q.supplier_id,'supplier',s.name,
    'status',q.status,'valid_until',q.valid_until,'lead_time_days',q.lead_time_days,'payment_terms',q.payment_terms,
    'supplier_ref',q.supplier_quote_no,'quote_date',q.quote_date,'updated_at',q.updated_at,'files',jsonb_array_length(q.attachments),
    'other_prs',(select count(*) from quotation_pr_links where quotation_id=q.id and pr_id<>p_pr)) order by q.created_at,q.id),'[]') into quotes
    from quotation_pr_links link join quotations q on q.id=link.quotation_id join partners s on s.id=q.supplier_id
    where link.pr_id=p_pr and q.status<>'cancelled';
  select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'material_id',l.material_id,'code',m.code,'name',coalesce(m.name,l.free_name),'unit',coalesce(u.code,l.free_unit),
    'qty',l.qty,'remaining',greatest(0,l.qty-coalesce((select sum(pl.qty) from po_lines pl join purchase_orders p on p.id=pl.po_id
      where pl.pr_line_id=l.id and p.status not in ('cancelled','rejected')),0)),
    'last_price',(select pl.unit_price from po_lines pl join purchase_orders p on p.id=pl.po_id where l.material_id is not null and pl.material_id=l.material_id
      and p.status in ('approved','sent','partial','received','closed') order by p.order_date desc,p.created_at desc limit 1)) order by l.id),'[]') into lines
    from pr_lines l left join materials m on m.id=l.material_id left join units u on u.id=m.unit_id where l.pr_id=p_pr;
  select coalesce(jsonb_agg(jsonb_build_object('quotation_id',q.id,'pr_line_id',l.id,'quotation_line_id',ql.id,
    'unit_price',ql.unit_price,'tax_rate',ql.tax_rate,'qty_offered',ql.qty,'note',ql.note,
    'match',case when ql.pr_line_id=l.id then 'line' else 'material' end)),'[]') into cells
    from quotation_pr_links link join quotations q on q.id=link.quotation_id join pr_lines l on l.pr_id=link.pr_id
    join lateral (select x.* from quotation_lines x where x.quotation_id=q.id and
      (x.pr_line_id=l.id or (l.material_id is not null and x.material_id=l.material_id))
      order by (x.pr_line_id=l.id) desc nulls last,x.position,x.id limit 1) ql on true
    where link.pr_id=p_pr and q.status<>'cancelled';
  return jsonb_build_object('quotes',quotes,'lines',lines,'cells',cells);
end $$;
revoke all on function quote_compare(uuid) from public,anon;
grant execute on function quote_compare(uuid) to authenticated;

create function quote_request(p_pr uuid,p_suppliers uuid[]) returns uuid[]
language plpgsql security definer set search_path=public as $$
declare doc purchase_requests; sid uuid; qid uuid; result uuid[]:='{}';
begin
  if not quote_can('create') or not has_perm('purchasing','create') then raise exception 'Purchase creation denied'; end if;
  select * into doc from purchase_requests where id=p_pr for update;
  if not found or doc.status not in ('draft','pending','approved','ordering','rejected') then raise exception 'Linked PR is not open'; end if;
  if coalesce(cardinality(p_suppliers),0)=0 then raise exception 'Choose an active supplier'; end if;
  for sid in select distinct unnest(p_suppliers) loop
    if not exists(select 1 from partners where id=sid and active and kind in ('supplier','both')) then raise exception 'Choose an active supplier'; end if;
    if exists(select 1 from quotations q join quotation_pr_links link on link.quotation_id=q.id where link.pr_id=p_pr
      and q.supplier_id=sid and q.status in ('requested','received','selected')) then continue; end if;
    insert into quotations(supplier_id,pr_id,status,note) values(sid,p_pr,'requested',doc.reason) returning id into qid;
    insert into quotation_pr_links values(qid,p_pr);
    insert into quotation_lines(quotation_id,pr_line_id,material_id,description,unit,qty,unit_price,tax_rate,position)
      select qid,l.id,l.material_id,coalesce(m.name,l.free_name),coalesce(u.code,l.free_unit),greatest(0,l.qty-l.ordered_qty),null,0,
        row_number() over(order by l.id)-1 from pr_lines l left join materials m on m.id=l.material_id left join units u on u.id=m.unit_id
        where l.pr_id=p_pr and l.qty>l.ordered_qty;
    result:=array_append(result,qid);
  end loop;
  return result;
end $$;
revoke all on function quote_request(uuid,uuid[]) from public,anon;
grant execute on function quote_request(uuid,uuid[]) to authenticated;

create table quote_selection_requests (
  id uuid primary key, pr_id uuid not null references purchase_requests(id), actor_id uuid not null references profiles(id),
  payload jsonb not null, po_ids uuid[] not null, created_at timestamptz not null default now()
);
alter table quote_selection_requests enable row level security;
revoke all on quote_selection_requests from public,anon,authenticated;

create function quote_select(p_pr uuid,p_choices jsonb,p_reason text default null,p_request_id uuid default gen_random_uuid()) returns uuid[]
language plpgsql security definer set search_path=public as $$
declare doc purchase_requests; line pr_lines; quote quotations; quoted quotation_lines; item jsonb;
  existing quote_selection_requests; remaining numeric; committed numeric; amount numeric; poid uuid;
  result uuid[]:='{}'; line_ids uuid[]:='{}'; groups jsonb:='{}'; fingerprint jsonb;
begin
  if auth.uid() is null or not has_perm('purchasing','view') or not has_perm('prices','view') or not has_perm('purchasing','edit')
    or not has_perm('purchasing.po','edit') then raise exception 'Purchase creation denied'; end if;
  if p_request_id is null or jsonb_typeof(p_choices) is distinct from 'array' or jsonb_array_length(p_choices)=0 then raise exception 'Choose quotation lines'; end if;
  fingerprint:=jsonb_build_object('choices',p_choices,'reason',p_reason);
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,3));
  select * into existing from quote_selection_requests where id=p_request_id;
  if found then
    if existing.pr_id<>p_pr or existing.actor_id<>auth.uid() or existing.payload<>fingerprint then raise exception 'Selection request conflict'; end if;
    return existing.po_ids;
  end if;
  select * into doc from purchase_requests where id=p_pr for update;
  if not found or doc.status not in ('approved','ordering') then raise exception 'PR must be approved before ordering'; end if;
  if doc.warehouse_id is null then raise exception 'Receiving warehouse required'; end if;
  -- Match quote locks before PR-line locks, as quote edits validate linked PR lines.
  perform 1 from quotations where id in(select (x->>'quotation_id')::uuid from jsonb_array_elements(p_choices) x) order by id for update;
  perform 1 from pr_lines where pr_id=p_pr order by id for update;
  for item in select value from jsonb_array_elements(p_choices) loop
    select * into line from pr_lines where id=(item->>'pr_line_id')::uuid and pr_id=p_pr;
    if not found or line.id=any(line_ids) then raise exception 'Invalid or duplicate PR line'; end if;
    line_ids:=array_append(line_ids,line.id);
    select q.* into quote from quotations q join quotation_pr_links link on link.quotation_id=q.id where q.id=(item->>'quotation_id')::uuid and link.pr_id=p_pr;
    if not found or quote.status not in ('received','selected','not_selected') then raise exception 'Quotation cannot be selected'; end if;
    if quote.valid_until is not null and quote.valid_until<(now() at time zone 'Asia/Ho_Chi_Minh')::date then raise exception 'QUOTE_EXPIRED: %',quote.code; end if;
    select * into quoted from quotation_lines l where quotation_id=quote.id and
      (pr_line_id=line.id or (line.material_id is not null and material_id=line.material_id))
      order by (pr_line_id=line.id) desc nulls last,position,id limit 1;
    if not found or quoted.unit_price is null then raise exception 'Quotation line has no price'; end if;
    select coalesce(sum(l.qty),0) into committed from po_lines l join purchase_orders p on p.id=l.po_id where l.pr_line_id=line.id and p.status not in ('cancelled','rejected');
    remaining:=line.qty-committed;
    if remaining<=0 then raise exception 'PR line already ordered'; end if;
    amount:=case when quoted.qty>0 then least(remaining,quoted.qty) else remaining end;
    poid:=(groups->>quote.id::text)::uuid;
    if poid is null then
      insert into purchase_orders(supplier_id,quotation_id,warehouse_id,expected_date,payment_terms,delivery_address,selection_note)
        values(quote.supplier_id,quote.id,doc.warehouse_id,case when quote.lead_time_days is not null then (now() at time zone 'Asia/Ho_Chi_Minh')::date+quote.lead_time_days end,
          quote.payment_terms,(select address from warehouses where id=doc.warehouse_id),nullif(btrim(p_reason),'')) returning id into poid;
      groups:=groups||jsonb_build_object(quote.id::text,poid); result:=array_append(result,poid);
    end if;
    insert into po_lines(po_id,pr_line_id,material_id,description,unit,qty,unit_price,tax_rate,note,position)
      values(poid,line.id,line.material_id,quoted.description,quoted.unit,amount,quoted.unit_price,quoted.tax_rate,quoted.note,cardinality(line_ids)-1);
    update quotations set status='selected',updated_at=clock_timestamp() where id=quote.id;
  end loop;
  update purchase_orders p set total=(select sum(qty*unit_price*(1+tax_rate/100)) from po_lines where po_id=p.id),updated_at=clock_timestamp() where id=any(result);
  insert into quote_selection_requests(id,pr_id,actor_id,payload,po_ids) values(p_request_id,p_pr,auth.uid(),fingerprint,result);
  return result;
end $$;
revoke all on function quote_select(uuid,jsonb,text,uuid) from public,anon;
grant execute on function quote_select(uuid,jsonb,text,uuid) to authenticated;
