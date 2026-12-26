-- 근무표: 월별 근무표, 개인별 근무(한 사람 = 한 달에 한 줄), 본인이 정한 연차·반차·대휴
-- 화면에서는 직접 읽고 쓸 수 없고, 서버(/api/schedule)가 로그인을 확인한 뒤 schedule_api 함수로만 처리합니다.
-- 기존 테이블(user_day_status, tasks 등)은 읽기만 하고 바꾸지 않습니다.
create table if not exists public.work_schedule_managers (
  user_id text primary key,
  created_at timestamptz not null default now()
);
create table if not exists public.work_schedules (
  month text primary key check (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  source_name text not null default '',
  chart jsonb not null default '[]'::jsonb,
  uploaded_by text not null default '',
  uploaded_at timestamptz not null default now(),
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);
create table if not exists public.work_schedule_rows (
  id uuid primary key default gen_random_uuid(),
  month text not null references public.work_schedules (month) on delete cascade,
  seq integer not null,
  team text not null default '',
  sheet_name text not null,
  user_id text,
  days jsonb not null default '{}'::jsonb,
  unique (month, user_id)
);
create index if not exists work_schedule_rows_month_idx on public.work_schedule_rows (month, seq);
create table if not exists public.work_schedule_leaves (
  user_id text not null,
  work_date date not null,
  kind text not null check (kind in ('연차', '오전반차', '오후반차', '대휴', '휴무', '근무')),
  status text not null default 'approved' check (status in ('approved', 'pending', 'rejected')),
  updated_by text not null default '',
  updated_at timestamptz not null default now(),
  primary key (user_id, work_date)
);
create index if not exists work_schedule_leaves_date_idx on public.work_schedule_leaves (work_date);

alter table public.work_schedule_managers enable row level security;
alter table public.work_schedules enable row level security;
alter table public.work_schedule_rows enable row level security;
alter table public.work_schedule_leaves enable row level security;
revoke all on public.work_schedule_managers, public.work_schedules, public.work_schedule_rows, public.work_schedule_leaves
  from anon, authenticated;

create or replace function public.schedule_api(p_actor text, p_action text, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor record;
  v_manager boolean;
  v_admin boolean;
  v_today date := (now() at time zone 'Asia/Seoul')::date;
  v_month text := p ->> 'month';
  v_date date;
  v_kind text;
  v_target text;
  v_item jsonb;
  v_seq integer := 0;
  v_row public.work_schedule_rows;
  v_months jsonb;
begin
  select u.id::text as id, u.name::text as name, upper(trim(coalesce(u.role::text, ''))) as role, u.is_suspended, u.department::text as department
    into v_actor from public.app_users u where u.id::text = p_actor;
  if not found or coalesce(v_actor.is_suspended, false) or coalesce(v_actor.department, '') = '퇴사자' then
    return jsonb_build_object('error', '로그인이 만료되었습니다. 다시 로그인해 주세요.', 'code', 401);
  end if;
  v_manager := exists (select 1 from public.work_schedule_managers m where m.user_id = v_actor.id);
  v_admin := v_actor.role in ('ADMIN', 'SUPER_ADMIN');
  if v_month is not null and v_month !~ '^\d{4}-(0[1-9]|1[0-2])$' then
    return jsonb_build_object('error', '월을 확인해 주세요.', 'code', 400);
  end if;

  if p_action in ('me', 'manage') then
    if p_action = 'manage' and not v_manager then
      return jsonb_build_object('error', '근무표 관리 권한이 없습니다.', 'code', 403);
    end if;
    select coalesce(jsonb_agg(s.month order by s.month), '[]'::jsonb) into v_months from public.work_schedules s;
    -- 월을 지정하지 않으면 이번 달, 없으면 다음에 올라온 달, 그것도 없으면 가장 최근 달
    if v_month is null then
      v_month := coalesce(
        (select min(s.month) from public.work_schedules s where s.month >= to_char(v_today, 'YYYY-MM')),
        (select max(s.month) from public.work_schedules s), to_char(v_today, 'YYYY-MM'));
    end if;
    v_date := (v_month || '-01')::date;
    if p_action = 'me' then
      return jsonb_build_object('manager', v_manager, 'months', v_months, 'month', v_month,
        'row', (select jsonb_build_object('name', r.sheet_name, 'team', r.team, 'days', r.days)
          from public.work_schedule_rows r where r.month = v_month and r.user_id = v_actor.id),
        'chart', coalesce((select s.chart from public.work_schedules s where s.month = v_month), '[]'::jsonb),
        'leaves', coalesce((select jsonb_agg(jsonb_build_object('date', l.work_date, 'kind', l.kind, 'status', l.status))
          from public.work_schedule_leaves l where l.user_id = v_actor.id and l.work_date >= v_date and l.work_date < v_date + interval '1 month'), '[]'::jsonb),
        'off', coalesce((select jsonb_agg(d.status_date) from public.user_day_status d
          where d.user_id::text = v_actor.id and d.status = '휴무' and d.status_date >= v_date and d.status_date < v_date + interval '1 month'), '[]'::jsonb));
    end if;
    return jsonb_build_object('months', v_months, 'month', v_month,
      'info', (select jsonb_build_object('source', s.source_name, 'uploadedAt', s.uploaded_at, 'updatedAt', s.updated_at,
          'uploadedBy', (select u.name from public.app_users u where u.id::text = s.uploaded_by))
        from public.work_schedules s where s.month = v_month),
      'chart', coalesce((select s.chart from public.work_schedules s where s.month = v_month), '[]'::jsonb),
      'rows', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'team', r.team, 'name', r.sheet_name, 'userId', r.user_id, 'days', r.days) order by r.seq)
        from public.work_schedule_rows r where r.month = v_month), '[]'::jsonb),
      'leaves', coalesce((select jsonb_agg(jsonb_build_object('userId', l.user_id, 'date', l.work_date, 'kind', l.kind, 'status', l.status))
        from public.work_schedule_leaves l where l.work_date >= v_date and l.work_date < v_date + interval '1 month'), '[]'::jsonb),
      'pending', coalesce((select jsonb_agg(jsonb_build_object('userId', l.user_id, 'date', l.work_date,
          'name', (select u.name from public.app_users u where u.id::text = l.user_id)) order by l.work_date)
        from public.work_schedule_leaves l where l.status = 'pending'), '[]'::jsonb),
      -- 전에 연결해 둔 이름(김OO A/B 등)은 다음 업로드 때 자동으로 연결합니다.
      'aliases', coalesce((select jsonb_object_agg(x.sheet_name, x.user_id) from (
          select r.sheet_name, min(r.user_id) as user_id from public.work_schedule_rows r where r.user_id is not null
          group by r.sheet_name having count(distinct r.user_id) = 1) x), '{}'::jsonb));

  elsif p_action = 'today' then
    -- 오늘 근무표가 있는 직원과 그중 쉬는 직원의 아이디만 돌려줍니다(근무 내용은 보내지 않음).
    return (
      with base as (
        select r.user_id, r.days ->> extract(day from v_today)::int::text as code
        from public.work_schedule_rows r where r.month = to_char(v_today, 'YYYY-MM') and r.user_id is not null
      ), merged as (
        select coalesce(b.user_id, l.user_id) as user_id,
          case when l.kind in ('연차', '대휴', '휴무') then true
               when l.kind in ('근무', '오전반차', '오후반차') then false
               else b.code in ('휴무', '턴', '연차', '대휴') or exists (select 1 from public.user_day_status d
                 where d.user_id::text = b.user_id and d.status_date = v_today and d.status = '휴무') end as is_off
        from base b full join (select * from public.work_schedule_leaves where work_date = v_today and status = 'approved') l on l.user_id = b.user_id
        where l.kind is not null or coalesce(b.code, '') <> ''
      )
      select jsonb_build_object(
        'on', coalesce(jsonb_agg(m.user_id) filter (where not m.is_off), '[]'::jsonb),
        'off', coalesce(jsonb_agg(m.user_id) filter (where m.is_off), '[]'::jsonb)) from merged m);

  elsif p_action = 'leave' then
    v_kind := p ->> 'kind';
    v_target := coalesce(p ->> 'userId', v_actor.id);
    if coalesce(p ->> 'date', '') !~ '^\d{4}-\d{2}-\d{2}$' then
      return jsonb_build_object('error', '날짜를 확인해 주세요.', 'code', 400);
    end if;
    v_date := (p ->> 'date')::date;
    if v_kind is not null and v_kind not in ('연차', '오전반차', '오후반차', '대휴', '휴무', '근무') then
      return jsonb_build_object('error', '근무 구분을 확인해 주세요.', 'code', 400);
    end if;
    if v_target <> v_actor.id and not v_manager
      and not (v_admin and v_date = v_today and coalesce(v_kind, '') in ('휴무', '근무')) then
      return jsonb_build_object('error', '본인 근무만 변경할 수 있습니다.', 'code', 403);
    end if;
    if not exists (select 1 from public.app_users u where u.id::text = v_target) then
      return jsonb_build_object('error', '직원을 찾을 수 없습니다.', 'code', 404);
    end if;
    if not v_manager and (v_date < v_today or v_date > v_today + 400) then
      return jsonb_build_object('error', '지난 날짜는 변경할 수 없습니다. 근무표 담당자에게 요청해 주세요.', 'code', 409);
    end if;
    if v_kind is null then
      delete from public.work_schedule_leaves where user_id = v_target and work_date = v_date;
      return jsonb_build_object('leave', null);
    end if;
    -- 대휴는 신청만 되고, 근무표 담당자가 확인해야 확정됩니다.
    insert into public.work_schedule_leaves as l (user_id, work_date, kind, status, updated_by)
      values (v_target, v_date, v_kind, case when v_kind = '대휴' then 'pending' else 'approved' end, v_actor.id)
      on conflict (user_id, work_date) do update set kind = excluded.kind, status = excluded.status, updated_by = excluded.updated_by, updated_at = now();
    return jsonb_build_object('leave', jsonb_build_object('date', v_date, 'kind', v_kind,
      'status', case when v_kind = '대휴' then 'pending' else 'approved' end));

  -- ── 아래는 근무표 담당자만 ──
  elsif not v_manager then
    return jsonb_build_object('error', '근무표 관리 권한이 없습니다.', 'code', 403);

  elsif p_action = 'decide' then
    update public.work_schedule_leaves set status = case when (p ->> 'approve')::boolean then 'approved' else 'rejected' end,
      updated_by = v_actor.id, updated_at = now()
      where user_id = p ->> 'userId' and work_date = (p ->> 'date')::date and kind = '대휴' and status = 'pending';
    if not found then return jsonb_build_object('error', '이미 처리되었거나 취소된 신청입니다.', 'code', 409); end if;
    return '{}'::jsonb;

  elsif p_action = 'upload' then
    if v_month is null or jsonb_typeof(p -> 'rows') is distinct from 'array' or jsonb_array_length(p -> 'rows') not between 1 and 200
      or jsonb_typeof(p -> 'chart') is distinct from 'array' then
      return jsonb_build_object('error', '근무표 내용을 확인해 주세요.', 'code', 400);
    end if;
    if exists (select 1 from jsonb_array_elements(p -> 'rows') i where i ->> 'userId' is not null
        group by i ->> 'userId' having count(*) > 1) then
      return jsonb_build_object('error', '한 계정이 두 사람에게 연결되어 있습니다.', 'code', 400);
    end if;
    if exists (select 1 from jsonb_array_elements(p -> 'rows') i where trim(coalesce(i ->> 'name', '')) = '' or jsonb_typeof(i -> 'days') is distinct from 'object'
        or (i ->> 'userId' is not null and not exists (select 1 from public.app_users u where u.id::text = i ->> 'userId'))) then
      return jsonb_build_object('error', '이름 또는 연결된 계정을 확인해 주세요.', 'code', 400);
    end if;
    insert into public.work_schedules as s (month, source_name, chart, uploaded_by, updated_by)
      values (v_month, left(coalesce(p ->> 'source', ''), 200), p -> 'chart', v_actor.id, v_actor.id)
      on conflict (month) do update set source_name = excluded.source_name, chart = excluded.chart,
        uploaded_by = excluded.uploaded_by, uploaded_at = now(), updated_by = excluded.updated_by, updated_at = now();
    delete from public.work_schedule_rows where month = v_month;
    for v_item in select value from jsonb_array_elements(p -> 'rows') loop
      v_seq := v_seq + 1;
      insert into public.work_schedule_rows (month, seq, team, sheet_name, user_id, days)
        values (v_month, v_seq, left(coalesce(v_item ->> 'team', ''), 40), left(trim(v_item ->> 'name'), 40), v_item ->> 'userId', v_item -> 'days');
    end loop;
    return jsonb_build_object('count', v_seq);

  elsif p_action in ('set-days', 'link') then
    select * into v_row from public.work_schedule_rows where id = (p ->> 'rowId')::uuid for update;
    if not found then return jsonb_build_object('error', '근무표가 새로 업로드되었습니다. 다시 열어 주세요.', 'code', 409); end if;
    if p_action = 'link' then
      if p ->> 'userId' is not null then
        if not exists (select 1 from public.app_users u where u.id::text = p ->> 'userId') then
          return jsonb_build_object('error', '직원을 찾을 수 없습니다.', 'code', 404);
        end if;
        if exists (select 1 from public.work_schedule_rows r where r.month = v_row.month and r.user_id = p ->> 'userId' and r.id <> v_row.id) then
          return jsonb_build_object('error', '이미 다른 사람에게 연결된 계정입니다.', 'code', 409);
        end if;
      end if;
      update public.work_schedule_rows set user_id = p ->> 'userId' where id = v_row.id;
    else
      if jsonb_typeof(p -> 'days') is distinct from 'object' or exists (
        select 1 from jsonb_each_text(p -> 'days') d where d.key !~ '^([1-9]|[12]\d|3[01])$' or length(coalesce(d.value, '')) > 30) then
        return jsonb_build_object('error', '변경할 근무를 확인해 주세요.', 'code', 400);
      end if;
      update public.work_schedule_rows set days = jsonb_strip_nulls(days || (p -> 'days')) where id = v_row.id;
      -- 담당자가 고친 날은 그 내용이 우선이므로, 본인이 정해 둔 연차·반차 등은 지웁니다.
      delete from public.work_schedule_leaves l where l.user_id = v_row.user_id
        and l.work_date in (select (v_row.month || '-' || lpad(d.key, 2, '0'))::date from jsonb_each(p -> 'days') d);
    end if;
    update public.work_schedules set updated_by = v_actor.id, updated_at = now() where month = v_row.month;
    return '{}'::jsonb;
  end if;
  return jsonb_build_object('error', '지원하지 않는 요청입니다.', 'code', 400);
end $$;
revoke all on function public.schedule_api(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.schedule_api(text, text, jsonb) to service_role;
