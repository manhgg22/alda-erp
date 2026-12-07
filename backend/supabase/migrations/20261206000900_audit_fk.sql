-- 0009 — Nối audit_log.user_id → profiles(id)
-- Không có khoá ngoại thì PostgREST không nhúng được `user:profiles(full_name)`
-- (lỗi PGRST200), làm hỏng trang Nhật ký kiểm toán và "Hoạt động gần đây" ở Tổng quan.

-- Trigger chỉ ghi user_id khi người đó có profile, để khoá ngoại không bao giờ chặn thao tác nghiệp vụ.
create or replace function audit_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into audit_log(user_id, table_name, op, row_id, old_data, new_data)
  values ((select p.id from profiles p where p.id = auth.uid()),
          tg_table_name, tg_op,
          case when tg_op = 'DELETE' then to_jsonb(old)->>'id' else to_jsonb(new)->>'id' end,
          case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) end,
          case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) end);
  return coalesce(new, old);
end $$;

-- Dòng cũ trỏ tới người không còn profile → để trống, rồi mới thêm khoá ngoại.
update audit_log a set user_id = null
where user_id is not null and not exists (select 1 from profiles p where p.id = a.user_id);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'audit_log_user_id_fkey') then
    alter table audit_log
      add constraint audit_log_user_id_fkey foreign key (user_id) references profiles(id) on delete set null;
  end if;
end $$;

create index if not exists audit_log_user_idx on audit_log(user_id);

-- Báo PostgREST nạp lại quan hệ mới
notify pgrst, 'reload schema';
