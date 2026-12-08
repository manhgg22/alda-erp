-- 0048 — Cầu nối ERPNext mở rộng được theo module (nhiều nhóm làm song song không ghi đè nhau)
--
-- 1. Danh sách loại thực thể outbox chuyển từ CHECK cố định sang bảng outbox_entities.
--    Module mới chỉ cần:  insert into outbox_entities(entity, module) values ('quality_inspection','qc') on conflict do nothing;
-- 2. bridge_failed gọi hook theo entity nếu có:  bridge_on_failed_<entity>(p_id uuid, p_error text)
--    → module tự trả lỗi về chứng từ của mình, không phải sửa bridge_failed.

create table outbox_entities (
  entity text primary key,
  module text not null default 'core',
  note text
);
insert into outbox_entities(entity, module) values
  ('unit','core'), ('category','core'), ('warehouse','core'), ('partner','core'), ('material','core'), ('product','core'), ('project','core'),
  ('bom','engineering'), ('stock_doc','warehouse'), ('stocktake','warehouse'), ('purchase_order','purchasing'),
  ('workstation','engineering'), ('routing','engineering'), ('work_order','mfg'), ('job_log','mfg'), ('wo_completion','mfg')
on conflict do nothing;
alter table outbox_entities enable row level security;
revoke all on outbox_entities from anon, authenticated;

alter table integration_outbox drop constraint integration_outbox_entity_check;
alter table integration_outbox add constraint integration_outbox_entity_fk foreign key (entity) references outbox_entities(entity);

create or replace function bridge_failed(p_outbox bigint, p_error text) returns void
language plpgsql security definer set search_path = public as $$
declare o integration_outbox; hook text;
begin
  perform bridge_guard();
  update integration_outbox set status = 'failed', done_at = now(), last_error = left(p_error, 2000) where id = p_outbox returning * into o;
  if o.entity = 'stock_doc' then
    update stock_docs set status = 'draft', erp_error = left(p_error, 1000), updated_at = clock_timestamp() where id = o.entity_id and status = 'posting';
  elsif o.entity = 'stocktake' then
    update stocktakes set status = 'counting', erp_error = left(p_error, 1000) where id = o.entity_id and status = 'posting';
  elsif o.entity = 'purchase_order' then
    update purchase_orders set erp_error = left(p_error, 1000) where id = o.entity_id;
  elsif o.entity = 'bom' then
    update bom set erp_error = left(p_error, 1000) where id = o.entity_id;
  elsif o.entity = 'work_order' then
    update work_orders set erp_error = left(p_error, 1000),
      status = case status when 'releasing' then 'draft' when 'cancelling' then 'released' else status end, updated_at = now() where id = o.entity_id;
  elsif o.entity = 'job_log' then
    update job_card_logs set status = 'failed', erp_error = left(p_error, 1000) where id = o.entity_id;
  elsif o.entity = 'wo_completion' then
    update wo_completions set status = 'failed', erp_error = left(p_error, 1000) where id = o.entity_id;
  else
    hook := 'bridge_on_failed_' || o.entity;
    if to_regprocedure(format('public.%I(uuid,text)', hook)) is not null then
      execute format('select public.%I($1, $2)', hook) using o.entity_id, left(p_error, 1000);
    end if;
  end if;
end $$;

-- Màn hình theo dõi đồng bộ: mọi người thấy lỗi đồng bộ của module mình có quyền xem
create or replace function erp_sync_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Access denied'; end if;
  return jsonb_build_object(
    'pending', (select count(*) from integration_outbox where status in ('pending','processing')),
    'failed_24h', (select count(*) from integration_outbox where status = 'failed' and done_at > now() - interval '1 day'),
    'last_sle', (select max(at) from stock_ledger where erp_sle is not null),
    'heartbeat', (select updated_at from bridge_state where key = 'heartbeat'),
    'recent_errors', case when is_admin() or has_perm('warehouse','view') then
      (select coalesce(jsonb_agg(jsonb_build_object('entity', entity, 'id', entity_id, 'error', last_error, 'at', coalesce(done_at, created_at)) order by id desc), '[]')
         from (select * from integration_outbox where last_error is not null order by id desc limit 10) e) else '[]'::jsonb end);
end $$;
