-- CABIN 근무 특이사항. 사람마다 한 줄씩 쌓이므로 서로 덮어쓰지 않습니다. 읽기·쓰기는 서버(/api/cabin-notes)만 합니다.
create table if not exists public.cabin_notes (
  id uuid primary key default gen_random_uuid(),
  work_date date not null,
  ship text not null,
  task_id uuid,
  title text,
  content text not null check (char_length(content) between 1 and 1000),
  notified boolean not null default false,
  author_id text not null,
  author_name text not null,
  created_at timestamptz not null default now()
);
create index if not exists cabin_notes_date_idx on public.cabin_notes (work_date desc, ship);
alter table public.cabin_notes enable row level security;
revoke all on public.cabin_notes from public, anon, authenticated;
grant select, insert, delete on public.cabin_notes to service_role;
