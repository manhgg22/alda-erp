-- Attachment policy checks must not require raw quotation/price table privileges.
create function quotation_file_linked(p_path text) returns boolean
language sql stable security definer set search_path=public as $$
  select auth.uid() is not null and has_perm('purchasing','view') and has_perm('prices','view') and exists(
    select 1 from quotations q cross join lateral jsonb_array_elements(q.attachments) f where f->>'path'=p_path);
$$;
revoke all on function quotation_file_linked(text) from public,anon;
grant execute on function quotation_file_linked(text) to authenticated;
drop policy quotation_files_read on storage.objects;
create policy quotation_files_read on storage.objects for select to authenticated using (
  bucket_id='quotation-files' and has_perm('purchasing','view') and has_perm('prices','view') and
  (split_part(name,'/',1)=auth.uid()::text or quotation_file_linked(name)));
drop policy quotation_files_delete on storage.objects;
create policy quotation_files_delete on storage.objects for delete to authenticated using (
  bucket_id='quotation-files' and split_part(name,'/',1)=auth.uid()::text and has_perm('purchasing','create')
  and has_perm('prices','view') and not quotation_file_linked(name));

-- The original quote tab is restricted to purchasing; PO remains readable with prices masked.
drop policy quotations_sel on quotations;
create policy quotations_sel on quotations for select using (has_perm('purchasing','view') and has_perm('prices','view'));
drop policy quotation_lines_sel on quotation_lines;
create policy quotation_lines_sel on quotation_lines for select using (has_perm('purchasing','view') and has_perm('prices','view'));
create or replace view quotations_v as
select q.id,q.code,q.pr_id,q.supplier_id,q.quote_date,q.valid_until,q.status,q.note,q.created_by,q.created_at,
  q.supplier_quote_no,q.lead_time_days,q.payment_terms,q.delivery_terms,q.contact_name,q.updated_at,
  case when has_perm('prices','view') then q.total end as total,
  s.name as supplier_name,r.code as pr_code,
  (select count(*) from quotation_lines l where l.quotation_id=q.id) as line_count,
  case when has_perm('prices','view') then jsonb_array_length(q.attachments) end as attachment_count
from quotations q join partners s on s.id=q.supplier_id left join purchase_requests r on r.id=q.pr_id
where auth.uid() is not null and has_perm('purchasing','view') and has_perm('prices','view');

alter function purchase_document_get(text,uuid) rename to purchase_document_get_internal;
revoke all on function purchase_document_get_internal(text,uuid) from authenticated,public,anon;
create function purchase_document_get(p_kind text,p_id uuid) returns jsonb
language plpgsql stable security definer set search_path=public as $$
begin
  if p_kind='quote' and not has_perm('prices','view') then raise exception 'Quotations are restricted to purchasing'; end if;
  return purchase_document_get_internal(p_kind,p_id);
end $$;
revoke all on function purchase_document_get(text,uuid) from public,anon;
grant execute on function purchase_document_get(text,uuid) to authenticated;
