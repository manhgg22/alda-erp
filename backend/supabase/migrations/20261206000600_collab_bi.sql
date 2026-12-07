-- 0006 — Việc của tôi, thông báo, chat, thông báo nội bộ, bình chọn, thưởng, BI

create table if not exists tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text,
  assignee_id uuid references profiles(id),
  created_by uuid default auth.uid() references profiles(id),
  ref_table text, ref_id uuid,                        -- liên kết chứng từ (vd PR chờ duyệt)
  status text not null default 'open' check (status in ('open','in_progress','done','cancelled')),
  due_date date,
  created_at timestamptz not null default now(),
  done_at timestamptz
);

create table if not exists notifications (
  id bigint generated always as identity primary key,
  user_id uuid not null references profiles(id) on delete cascade,
  title text not null,
  body text,
  link text,                                          -- đường dẫn trong app
  read_at timestamptz,
  created_at timestamptz not null default now()
);

-- Chat nội bộ (Supabase Realtime)
create table if not exists chat_channels (
  id uuid primary key default gen_random_uuid(),
  name text,
  is_direct boolean not null default false,
  created_by uuid default auth.uid() references profiles(id),
  created_at timestamptz not null default now()
);
create table if not exists chat_members (
  channel_id uuid references chat_channels(id) on delete cascade,
  user_id uuid references profiles(id) on delete cascade,
  last_read_at timestamptz,
  primary key (channel_id, user_id)
);
create table if not exists chat_messages (
  id bigint generated always as identity primary key,
  channel_id uuid not null references chat_channels(id) on delete cascade,
  user_id uuid not null default auth.uid() references profiles(id),
  body text,
  file_path text,
  created_at timestamptz not null default now()
);

create or replace function is_chat_member(p_channel uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from chat_members where channel_id = p_channel and user_id = auth.uid());
$$;

-- Thông báo nội bộ, bình chọn, thưởng (route announcements / poll / binhchon / thuong ở hệ thống gốc)
create table if not exists announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text,
  pinned boolean not null default false,
  created_by uuid default auth.uid() references profiles(id),
  created_at timestamptz not null default now()
);
create table if not exists polls (
  id uuid primary key default gen_random_uuid(),
  question text not null,
  multi boolean not null default false,
  closes_at timestamptz,
  created_by uuid default auth.uid() references profiles(id),
  created_at timestamptz not null default now()
);
create table if not exists poll_options (
  id uuid primary key default gen_random_uuid(),
  poll_id uuid not null references polls(id) on delete cascade,
  label text not null
);
create table if not exists poll_votes (
  poll_id uuid references polls(id) on delete cascade,
  option_id uuid references poll_options(id) on delete cascade,
  user_id uuid default auth.uid() references profiles(id),
  primary key (poll_id, option_id, user_id)
);
create table if not exists rewards (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references employees(id),
  reason text not null,
  amount numeric default 0,
  points int default 0,
  given_by uuid default auth.uid() references profiles(id),
  given_at timestamptz not null default now()
);

-- BI: câu hỏi (truy vấn đã lưu) và dashboard gồm nhiều thẻ
create table if not exists bi_questions (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text,
  source text not null,                               -- tên view/bảng được phép, vd v_stock_balances
  config jsonb not null default '{}'::jsonb,          -- {groupBy, metric, filters, chart}
  created_by uuid default auth.uid() references profiles(id),
  is_template boolean not null default false,         -- "Thư viện mẫu"
  created_at timestamptz not null default now()
);
create table if not exists bi_dashboards (
  id uuid primary key default gen_random_uuid(),
  name text not null,                                 -- vd "Điều hành"
  description text,
  shared boolean not null default true,
  created_by uuid default auth.uid() references profiles(id),
  created_at timestamptz not null default now()
);
create table if not exists bi_dashboard_cards (
  id uuid primary key default gen_random_uuid(),
  dashboard_id uuid not null references bi_dashboards(id) on delete cascade,
  question_id uuid not null references bi_questions(id) on delete cascade,
  x int not null default 0, y int not null default 0, w int not null default 6, h int not null default 4
);

-- Tạo cuộc trò chuyện + thêm thành viên trong một bước (người tạo tự động là thành viên)
create or replace function create_chat_channel(p_name text, p_members uuid[]) returns uuid
language plpgsql security definer set search_path = public as $$
declare cid uuid;
begin
  if not has_perm('chat','create') then raise exception 'Không có quyền tạo cuộc trò chuyện'; end if;
  insert into chat_channels(name, is_direct, created_by)
  values (nullif(p_name,''), (coalesce(array_length(p_members,1),0) = 1 and nullif(p_name,'') is null), auth.uid())
  returning id into cid;
  insert into chat_members(channel_id, user_id)
  select cid, u from unnest(array_append(p_members, auth.uid())) as u
  on conflict do nothing;
  return cid;
end $$;

-- Gửi thông báo cho người dùng (dùng trong các luồng duyệt)
create or replace function notify(p_user uuid, p_title text, p_body text, p_link text) returns void
language sql security definer set search_path = public as $$
  insert into notifications(user_id, title, body, link) values (p_user, p_title, p_body, p_link);
$$;
