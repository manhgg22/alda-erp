create function quote_pr_options() returns table(id uuid,code text,title text,status text,line_count bigint,quote_count bigint)
language plpgsql stable security definer set search_path=public as $$
begin
  if auth.uid() is null or not has_perm('purchasing','view') or not has_perm('prices','view') then raise exception 'Purchase document access denied'; end if;
  return query select r.id,r.code,r.title,r.status,
    (select count(*) from pr_lines l where l.pr_id=r.id),
    (select count(*) from quotation_pr_links l join quotations q on q.id=l.quotation_id where l.pr_id=r.id and q.status<>'cancelled')
    from purchase_requests r where r.status in ('draft','pending','approved','ordering') order by r.created_at desc;
end $$;
revoke all on function quote_pr_options() from public,anon;
grant execute on function quote_pr_options() to authenticated;
