-- 배 모니터링 권한을 근무표에 맞춥니다.
--  보기 : 지금 그 호선 근무자(CABIN, S/T)와 관리자
--  알람 : 지금 그 호선 근무자(자동)와, PC에서 고른 관리자
-- 근무가 끝나면 저절로 빠지고 다음 근무자로 넘어갑니다. 근무표 표는 읽기만 합니다.

-- 지금이 어느 날의 주간/야간인지. 교대 시각은 여기에서만 바꿉니다. 자정을 넘긴 야간은 전날 근무표를 봅니다.
create function public.ship_monitor_shift(p_now timestamptz default now()) returns table (work_date date, shift text, starts_at timestamptz, ends_at timestamptz)
language sql stable set search_path = '' as $$
  with c as (select time '07:00' as day_start, time '19:00' as night_start, p_now at time zone 'Asia/Seoul' as t),
  s as (select case when t::time < day_start then t::date - 1 else t::date end as d,
      t::time >= day_start and t::time < night_start as is_day, day_start, night_start from c)
  select d, case when is_day then '주간' else '야간' end,
    (d + case when is_day then day_start else night_start end) at time zone 'Asia/Seoul',
    (case when is_day then d + night_start else d + 1 + day_start end) at time zone 'Asia/Seoul'
  from s
$$;

-- 배마다 지금 볼 수 있고 알람을 받는 사람. 휴가 처리는 근무표의 호선별 근무자 검색과 같습니다.
create function public.ship_monitor_people() returns table (monitor_id uuid, user_id text, name text, crew boolean)
language sql stable security definer set search_path = '' as $$
  with s as (select * from public.ship_monitor_shift()),
  crew as (
    select m.id as monitor_id, r.user_id
    from public.ship_monitors m cross join s
    join public.work_schedule_rows r on r.month = to_char(s.work_date, 'YYYY-MM')
      and r.days ->> extract(day from s.work_date)::int::text in ('S' || m.ship_no || ' ' || s.shift, 'S' || m.ship_no || 'S/T' || s.shift)
    left join public.work_schedule_leaves l on l.user_id = r.user_id and l.status = 'approved' and l.work_date = s.work_date
    where m.revoked_at is null and r.user_id is not null
      and coalesce(l.kind, '') not in ('연차', '대휴', '휴무')
      and (l.kind is not null or not exists (select 1 from public.user_day_status x
        where x.user_id::text = r.user_id and x.status = '휴무' and x.status_date = s.work_date)))
  select p.monitor_id, u.id::text, coalesce(u.name, '')::text, bool_or(p.crew)
  from (select c.monitor_id, c.user_id, true as crew from crew c
    union all select v.monitor_id, v.user_id, false from public.ship_monitor_viewers v) p
  join public.app_users u on u.id = p.user_id
  where u.is_retired is not true and u.is_suspended is not true and u.department is distinct from '퇴사자'
    and (p.crew or upper(trim(coalesce(u.role, ''))) in ('ADMIN', 'SUPER_ADMIN'))
  group by p.monitor_id, u.id, u.name
$$;

create or replace function public.ship_monitor_pending()
returns table (alarm_id uuid, monitor_id uuid, user_id text, last_push_at timestamptz)
language sql stable set search_path = '' as $$
  select a.id, a.monitor_id, p.user_id, a.last_push_at
  from public.ship_monitor_alarms a
  join public.ship_monitors m on m.id = a.monitor_id and m.revoked_at is null
  join public.ship_monitor_people() p on p.monitor_id = a.monitor_id and p.user_id = any (a.recipients)
  where not a.acks ? p.user_id
    and (a.kind = 'pc' or (a.kind = 'offline' and a.ended_at is null) or (a.kind = 'stop' and a.last_push_at is null))
$$;

create or replace function public.ship_monitor_raise(p_monitor uuid, p_ship text, p_kind text, p_message text) returns void
language sql set search_path = '' as $$
  insert into public.ship_monitor_alarms (monitor_id, ship_no, kind, message, recipients)
  values (p_monitor, p_ship, p_kind, p_message, array(select p.user_id from public.ship_monitor_people() p where p.monitor_id = p_monitor))
$$;

-- 교대한 사람에게 아직 이어지고 아무도 확인하지 않은 알람을 넘깁니다. 배를 옮긴 뒤의 이전 호선 알람은 넘기지 않습니다.
create function public.ship_monitor_handover() returns void
language sql security definer set search_path = '' as $$
  update public.ship_monitor_alarms a set recipients = array(select distinct x from unnest(a.recipients || n.ids) x)
  from (select p.monitor_id, array_agg(p.user_id) as ids from public.ship_monitor_people() p group by 1) n, public.ship_monitors m
  where n.monitor_id = a.monitor_id and m.id = a.monitor_id and m.ship_no = a.ship_no
    and a.kind <> 'stop' and a.ended_at is null and a.pc_acked_at is null and a.acks = '{}' and not n.ids <@ a.recipients
$$;

-- users는 고를 수 있는 관리자와 지금 근무자, viewers는 알람을 받게 고른 관리자, crew는 지금 근무자입니다.
create or replace function public.ship_monitor_info(p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare m public.ship_monitors; v_crew text[];
begin
  select * into m from public.ship_monitors where key_hash = sha256(convert_to(p_key, 'UTF8')) and revoked_at is null;
  if not found then return jsonb_build_object('ok', false, 'code', 'KEY', 'error', '연결이 끊긴 PC입니다. 다시 연결해 주세요.'); end if;
  v_crew := array(select p.user_id from public.ship_monitor_people() p where p.monitor_id = m.id and p.crew order by p.name);
  return jsonb_build_object('ok', true, 'ship_no', m.ship_no, 'crew', to_jsonb(v_crew),
    'shift', (select jsonb_build_object('name', s.shift, 'from', s.starts_at, 'to', s.ends_at) from public.ship_monitor_shift() s),
    'viewers', coalesce((select jsonb_agg(v.user_id order by v.user_id) from public.ship_monitor_viewers v
      join public.app_users u on u.id = v.user_id where v.monitor_id = m.id and upper(trim(coalesce(u.role, ''))) in ('ADMIN', 'SUPER_ADMIN')), '[]'),
    'ships', coalesce((select jsonb_agg(jsonb_build_object('ship_no', s.ship_no, 'ship_name', s.ship_name) order by s.ship_no) from public.ships s), '[]'),
    'users', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'name', u.name, 'department', coalesce(u.department, ''),
        'admin', upper(trim(coalesce(u.role, ''))) in ('ADMIN', 'SUPER_ADMIN'),
        'push', exists (select 1 from public.push_subscriptions p where p.user_id = u.id)) order by u.name)
      from public.app_users u where u.is_retired is not true and u.is_suspended is not true and u.department is distinct from '퇴사자'
        and (upper(trim(coalesce(u.role, ''))) in ('ADMIN', 'SUPER_ADMIN') or u.id = any (v_crew))), '[]'));
end $$;

-- 1.23이 보내는 볼 사람 목록에 관리자가 아닌 사람이 있어도 오류 없이 빼고 저장합니다. 근무자는 고르지 않아도 들어갑니다.
do $do$
declare
  v_def text := pg_get_functiondef('public.ship_monitor_setup(text,text,text[])'::regprocedure);
  v_check text := '  if p_ship_no is not null and p_ship_no is distinct from m.ship_no then';
  v_old text := 'where a.monitor_id = m.id and a.ended_at is null and a.kind <> ''stop'';';
begin
  if position(v_check in v_def) = 0 or position(v_old in v_def) = 0 then raise exception '바꿀 부분을 찾지 못했습니다'; end if;
  v_def := replace(v_def, v_check, $a$  if p_viewers is not null then
    v_ids := array(select u.id::text from public.app_users u where u.id = any (v_ids) and upper(trim(coalesce(u.role, ''))) in ('ADMIN', 'SUPER_ADMIN'));
  end if;
$a$ || v_check);
  execute v_def;

  v_def := pg_get_functiondef('public.ship_monitor_send(text,boolean,jsonb,jsonb)'::regprocedure);
  v_old := 'array(select v.user_id from public.ship_monitor_viewers v where v.monitor_id = m.id)';
  if position(v_old in v_def) = 0 then raise exception '바꿀 부분을 찾지 못했습니다'; end if;
  execute replace(v_def, v_old, 'array(select p.user_id from public.ship_monitor_people() p where p.monitor_id = m.id)');

  v_def := pg_get_functiondef('public.ship_monitor_tick()'::regprocedure);
  v_old := '  perform public.ship_monitor_dispatch();';
  if position(v_old in v_def) = 0 then raise exception '바꿀 부분을 찾지 못했습니다'; end if;
  execute replace(v_def, v_old, E'  perform public.ship_monitor_handover();\n' || v_old);
end $do$;

revoke all on function public.ship_monitor_shift(timestamptz), public.ship_monitor_people(), public.ship_monitor_handover() from public, anon, authenticated, service_role;
grant execute on function public.ship_monitor_people() to service_role;
