alter table quotations drop constraint quotations_status_check;
update quotations set status=case status when 'draft' then 'requested' when 'rejected' then 'not_selected' else status end;
alter table quotations alter column status set default 'received';
alter table quotations add constraint quotations_status_check check(status in ('requested','received','selected','not_selected','expired','cancelled'));
alter table quotations add column cancel_reason text;

create function quotation_unique_reference() returns trigger
language plpgsql security definer set search_path=public as $$
begin
  if nullif(btrim(new.supplier_quote_no),'') is not null then
    perform pg_advisory_xact_lock(hashtextextended(new.supplier_id::text||':'||btrim(new.supplier_quote_no),1));
    if exists(select 1 from quotations where supplier_id=new.supplier_id and btrim(supplier_quote_no)=btrim(new.supplier_quote_no) and id<>new.id) then
      raise exception 'QUOTE_DUPLICATE: %',new.supplier_quote_no;
    end if;
  end if;
  return new;
end $$;
revoke all on function quotation_unique_reference() from public,anon,authenticated;
create trigger quotation_unique_reference before insert or update of supplier_id,supplier_quote_no on quotations for each row execute function quotation_unique_reference();

create or replace function purchase_document_get(p_kind text,p_id uuid) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare result jsonb; links jsonb; orders jsonb; supplier text; creator text;
begin
  result:=purchase_document_get_workflow(p_kind,p_id);
  if p_kind='quote' then
    select s.name,p.full_name into supplier,creator from quotations q join partners s on s.id=q.supplier_id left join profiles p on p.id=q.created_by where q.id=p_id;
    select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'code',r.code,'title',r.title,'status',r.status) order by r.code),'[]') into links
      from quotation_pr_links l join purchase_requests r on r.id=l.pr_id where l.quotation_id=p_id;
    select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'code',p.code,'status',p.status,'total',p.total) order by p.created_at),'[]') into orders from purchase_orders p where p.quotation_id=p_id;
    result:=jsonb_set(result,'{head}',(result->'head')||jsonb_build_object('supplier_name',supplier,'creator',creator,'pr_ids',(select coalesce(jsonb_agg(l->'id'),'[]') from jsonb_array_elements(links) l)));
    result:=result||jsonb_build_object('prs',links,'pos',orders);
  end if;
  return result;
end $$;

create function quote_action(p_id uuid,p_action text,p_expected_updated_at timestamptz,p_payload jsonb default '{}') returns jsonb
language plpgsql security definer set search_path=public as $$
declare q quotations; pid uuid; file jsonb;
begin
  if auth.uid() is null or not has_perm('purchasing','view') or not has_perm('prices','view') or not has_perm('purchasing.quotes','edit') then raise exception 'Purchase editing denied'; end if;
  select * into q from quotations where id=p_id for update;
  if not found then raise exception 'Purchase document not found'; end if;
  if p_expected_updated_at is null or q.updated_at<>p_expected_updated_at then raise exception 'Document changed in another session. Reload before saving.'; end if;
  if q.status='cancelled' then raise exception 'Document is not editable'; end if;
  if p_action='cancel' then
    if not has_perm('purchasing.quotes','delete') then raise exception 'Purchase editing denied'; end if;
    if exists(select 1 from purchase_orders where quotation_id=p_id) then raise exception 'Quotation has linked purchase orders'; end if;
    if nullif(btrim(p_payload->>'reason'),'') is null then raise exception 'Cancellation reason required'; end if;
    update quotations set status='cancelled',cancel_reason=btrim(p_payload->>'reason') where id=p_id;
  elsif p_action in ('link','unlink') then
    pid:=(p_payload->>'pr_id')::uuid;
    if not exists(select 1 from purchase_requests where id=pid) then raise exception 'Linked PR not found'; end if;
    if p_action='link' then
      if not exists(select 1 from purchase_requests where id=pid and status in ('draft','pending','approved','ordering')) then raise exception 'Linked PR is not open'; end if;
      insert into quotation_pr_links values(p_id,pid) on conflict do nothing;
    else
      delete from quotation_pr_links where quotation_id=p_id and pr_id=pid;
      update quotation_lines set pr_line_id=null where quotation_id=p_id and pr_line_id in(select id from pr_lines where pr_id=pid);
    end if;
    update quotations set pr_id=(select pr_id from quotation_pr_links where quotation_id=p_id order by pr_id limit 1) where id=p_id;
  elsif p_action='attach' then
    file:=p_payload->'file';
    if nullif(file->>'name','') is null or (file->>'path') not like auth.uid()::text||'/'||p_id::text||'/%'
      or not exists(select 1 from storage.objects where bucket_id='quotation-files' and name=file->>'path') then raise exception 'Invalid quotation attachment'; end if;
    if not exists(select 1 from jsonb_array_elements(q.attachments) f where f->>'path'=file->>'path') then
      update quotations set attachments=attachments||jsonb_build_array(file) where id=p_id;
    end if;
  elsif p_action='remove_file' then
    update quotations set attachments=(select coalesce(jsonb_agg(f),'[]') from jsonb_array_elements(q.attachments) f where f->>'path' is distinct from p_payload->>'path') where id=p_id;
  else raise exception 'Invalid quotation action'; end if;
  update quotations set updated_at=clock_timestamp() where id=p_id;
  return purchase_document_get('quote',p_id);
end $$;
revoke all on function quote_action(uuid,text,timestamptz,jsonb) from public,anon;
grant execute on function quote_action(uuid,text,timestamptz,jsonb) to authenticated;
