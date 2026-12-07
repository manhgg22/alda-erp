create table po_files (
  id uuid primary key default gen_random_uuid(), po_id uuid not null references purchase_orders(id) on delete cascade,
  line_id uuid references po_lines(id) on delete cascade, name text not null, path text not null unique,
  size bigint not null default 0, uploaded_by uuid not null default auth.uid() references profiles(id), created_at timestamptz not null default now()
);
alter table po_files enable row level security;
create policy po_files_read on po_files for select to authenticated using(has_perm('purchasing','view') and has_perm('prices','view'));
create policy po_files_insert on po_files for insert to authenticated with check(has_perm('purchasing','edit') and has_perm('prices','view') and uploaded_by=auth.uid()
  and split_part(path,'/',1)=auth.uid()::text and split_part(path,'/',2)=po_id::text
  and (line_id is null or exists(select 1 from po_lines l where l.id=line_id and l.po_id=po_files.po_id)));
create policy po_files_delete on po_files for delete to authenticated using(has_perm('purchasing','edit') and has_perm('prices','view'));
revoke update on po_files from authenticated,anon;
insert into storage.buckets(id,name,public) values('po-files','po-files',false) on conflict(id) do nothing;
create policy po_storage_read on storage.objects for select to authenticated using(bucket_id='po-files' and has_perm('purchasing','view') and has_perm('prices','view') and
  (split_part(name,'/',1)=auth.uid()::text or exists(select 1 from po_files f where f.path=name)));
create policy po_storage_insert on storage.objects for insert to authenticated with check(bucket_id='po-files' and has_perm('purchasing','edit') and has_perm('prices','view') and split_part(name,'/',1)=auth.uid()::text);
create policy po_storage_delete on storage.objects for delete to authenticated using(bucket_id='po-files' and has_perm('purchasing','edit') and has_perm('prices','view') and
  split_part(name,'/',1)=auth.uid()::text and not exists(select 1 from po_files f where f.path=name));
