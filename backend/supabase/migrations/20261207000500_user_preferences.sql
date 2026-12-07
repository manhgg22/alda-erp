create table user_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade default auth.uid(),
  theme text not null default 'system' check (theme in ('system','light','dark')),
  color_set text not null default 'company' check (color_set in ('company','steel','jade','violet','ocean','plum','graphite','red')),
  updated_at timestamptz not null default now()
);
alter table user_preferences enable row level security;
create policy preferences_own on user_preferences for all to authenticated
  using (user_id = auth.uid() and my_role() <> 'none')
  with check (user_id = auth.uid() and my_role() <> 'none');
