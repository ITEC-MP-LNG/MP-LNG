-- Status > Leak 현황 테이블 + 사진 버킷
-- 읽기/쓰기는 서버 API(/api/leaks)가 관리자 세션을 확인한 뒤 service role로만 합니다.
-- RLS만 켜고 정책을 만들지 않으므로 브라우저(anon)에서 직접 접근할 수 없습니다.

create table if not exists public.leak_records (
  id uuid primary key default gen_random_uuid(),
  ship_no text not null,
  tank text not null check (tank in ('TK1','TK2','TK3','TK4','DF')),
  level text not null default '',
  wall text not null default '',
  welding text not null default '',
  defect text not null default '',
  leak_value text not null default '',
  note text not null default '',
  official boolean not null default true,
  map_x double precision,
  map_y double precision,
  photos jsonb not null default '[]'::jsonb,
  created_by text not null default '',
  updated_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists leak_records_ship_idx on public.leak_records (ship_no);
alter table public.leak_records enable row level security;

-- 사진 버킷: 공개 URL로 읽기(다른 사진 버킷과 동일). 업로드·삭제는 API(service role)만.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('leak-photos', 'leak-photos', true, 1048576, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

-- 이 프로젝트는 새 테이블에 service_role 읽기·쓰기 권한이 자동으로 붙지 않으므로 직접 부여.
-- anon/authenticated 에는 아무 권한도 주지 않습니다.
grant select, insert, update, delete on public.leak_records to service_role;
revoke all on public.leak_records from anon, authenticated;
