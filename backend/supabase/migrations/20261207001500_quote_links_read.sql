alter function purchase_document_get(text,uuid) rename to purchase_document_get_workflow;
revoke all on function purchase_document_get_workflow(text,uuid) from public,anon,authenticated;
create function purchase_document_get(p_kind text,p_id uuid) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare result jsonb; ids jsonb;
begin
  result:=purchase_document_get_workflow(p_kind,p_id);
  if p_kind='quote' then
    select coalesce(jsonb_agg(pr_id),'[]') into ids from quotation_pr_links where quotation_id=p_id;
    result:=jsonb_set(result,'{head}',(result->'head')||jsonb_build_object('pr_ids',ids));
  end if;
  return result;
end $$;
revoke all on function purchase_document_get(text,uuid) from public,anon;
grant execute on function purchase_document_get(text,uuid) to authenticated;
create or replace view quotations_v as
select q.id,q.code,q.pr_id,q.supplier_id,q.quote_date,q.valid_until,q.status,q.note,q.created_by,q.created_at,
  q.supplier_quote_no,q.lead_time_days,q.payment_terms,q.delivery_terms,q.contact_name,q.updated_at,
  case when has_perm('prices','view') then q.total end as total,s.name as supplier_name,
  (select string_agg(r.code,', ' order by r.code) from quotation_pr_links link join purchase_requests r on r.id=link.pr_id where link.quotation_id=q.id) as pr_code,
  (select count(*) from quotation_lines l where l.quotation_id=q.id) as line_count,
  case when has_perm('prices','view') then jsonb_array_length(q.attachments) end as attachment_count
from quotations q join partners s on s.id=q.supplier_id
where auth.uid() is not null and has_perm('purchasing','view') and has_perm('prices','view');
