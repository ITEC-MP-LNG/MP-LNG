-- 1. 관리자 알람: 현장 PC에서 고르지 않고, 관리자가 앱에서 호선마다 자기 알람을 켜고 끕니다.
--    PC를 다시 연결해도 남도록 PC가 아니라 호선 번호로 저장합니다.
-- 2. 전 공정이 완료된 호선은 PC의 호선 목록과 휴대폰에서 빠집니다. ships 표는 읽기만 합니다.
create table public.ship_monitor_admins (
  ship_no text not null,
  user_id text not null,
  primary key (ship_no, user_id)
);
alter table public.ship_monitor_admins enable row level security;
revoke all on public.ship_monitor_admins from anon, authenticated;
grant select, insert, update, delete on public.ship_monitor_admins to service_role;

-- PC에서 이미 골라 둔 관리자를 옮깁니다. PC가 다시 연결되어 호선이 비었으면 그 PC의 마지막 알람에 남은 호선을 씁니다.
insert into public.ship_monitor_admins
select distinct s.ship_no, v.user_id
from public.ship_monitor_viewers v
join public.ship_monitors m on m.id = v.monitor_id
join public.app_users u on u.id = v.user_id and upper(trim(coalesce(u.role, ''))) in ('ADMIN', 'SUPER_ADMIN')
cross join lateral (select coalesce(m.ship_no, (select a.ship_no from public.ship_monitor_alarms a where a.monitor_id = m.id order by a.created_at desc limit 1)) as ship_no) s
where s.ship_no is not null;

-- 전 공정 완료 판정. components/ShipInfo.tsx의 getTankLinkedCommissioningStatus와 같은 규칙입니다. 그쪽을 바꾸면 여기도 바꿔야 합니다.
-- (쓰는 탱크 모두에서 모든 공정의 날짜와 값이 채워짐. Gas Trial은 After G/T SBTT가 시작되면 완료)
create function public.ship_monitor_done(p_tanks jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(bool_and(
    coalesce(t.v -> k.key ->> 'value', '') <> ''
    and case when k.key in ('pbgt', 'nh3_welding')
      then coalesce(t.v -> k.key ->> 'startDate', '') <> '' and coalesce(t.v -> k.key ->> 'endDate', '') <> ''
      else coalesce(t.v -> k.key ->> 'date', '') <> '' end
    and (k.key <> 'pbgt' or coalesce(t.v -> k.key ->> 'finalValue', '') <> '')), false)
  from (select p_tanks -> n as v from unnest(array['TK1', 'TK2', 'TK3', 'TK4']) n) t
  cross join unnest(array['st_1st', 'st_2nd', 'nh3_uf', 'nh3_welding', 'pbgt', 'bf_sbtt', 'at_sbtt']) as k(key)
  where coalesce(t.v ->> 'enabled', '') <> 'false'
$$;

-- 화면에 보이는 배(연결되어 있고 완료되지 않은 호선)
create function public.ship_monitor_open() returns table (monitor_id uuid, ship_no text)
language sql stable security definer set search_path = '' as $$
  select m.id, m.ship_no from public.ship_monitors m
  where m.revoked_at is null and m.ship_no is not null
    and not exists (select 1 from public.ships s where s.ship_no = m.ship_no and public.ship_monitor_done(s.tank_status))
$$;

create or replace function public.ship_monitor_people() returns table (monitor_id uuid, user_id text, name text, crew boolean)
language sql stable security definer set search_path = '' as $$
  with s as (select * from public.ship_monitor_shift()),
  o as (select * from public.ship_monitor_open()),
  crew as (
    select o.monitor_id, r.user_id
    from o cross join s
    join public.work_schedule_rows r on r.month = to_char(s.work_date, 'YYYY-MM')
      and r.days ->> extract(day from s.work_date)::int::text in ('S' || o.ship_no || ' ' || s.shift, 'S' || o.ship_no || 'S/T' || s.shift)
    left join public.work_schedule_leaves l on l.user_id = r.user_id and l.status = 'approved' and l.work_date = s.work_date
    where r.user_id is not null
      and coalesce(l.kind, '') not in ('연차', '대휴', '휴무')
      and (l.kind is not null or not exists (select 1 from public.user_day_status x
        where x.user_id::text = r.user_id and x.status = '휴무' and x.status_date = s.work_date)))
  select p.monitor_id, u.id::text, coalesce(u.name, '')::text, bool_or(p.crew)
  from (select c.monitor_id, c.user_id, true as crew from crew c
    union all select o.monitor_id, a.user_id, false from o join public.ship_monitor_admins a on a.ship_no = o.ship_no) p
  join public.app_users u on u.id = p.user_id
  where u.is_retired is not true and u.is_suspended is not true and u.department is distinct from '퇴사자'
    and (p.crew or upper(trim(coalesce(u.role, ''))) in ('ADMIN', 'SUPER_ADMIN'))
  group by p.monitor_id, u.id, u.name
$$;

-- viewers는 앱에서 이 호선의 알람을 켠 관리자입니다(보여 주기만 함).
create or replace function public.ship_monitor_info(p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare m public.ship_monitors; v_crew text[];
begin
  select * into m from public.ship_monitors where key_hash = sha256(convert_to(p_key, 'UTF8')) and revoked_at is null;
  if not found then return jsonb_build_object('ok', false, 'code', 'KEY', 'error', '연결이 끊긴 PC입니다. 다시 연결해 주세요.'); end if;
  v_crew := array(select p.user_id from public.ship_monitor_people() p where p.monitor_id = m.id and p.crew order by p.name);
  return jsonb_build_object('ok', true, 'ship_no', m.ship_no, 'crew', to_jsonb(v_crew),
    'shift', (select jsonb_build_object('name', s.shift, 'from', s.starts_at, 'to', s.ends_at) from public.ship_monitor_shift() s),
    'viewers', coalesce((select jsonb_agg(a.user_id order by a.user_id) from public.ship_monitor_admins a
      join public.app_users u on u.id = a.user_id where a.ship_no = m.ship_no and upper(trim(coalesce(u.role, ''))) in ('ADMIN', 'SUPER_ADMIN')), '[]'),
    'ships', coalesce((select jsonb_agg(jsonb_build_object('ship_no', s.ship_no, 'ship_name', s.ship_name) order by s.ship_no)
      from public.ships s where not public.ship_monitor_done(s.tank_status)), '[]'),
    'users', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'name', u.name, 'department', coalesce(u.department, ''),
        'admin', upper(trim(coalesce(u.role, ''))) in ('ADMIN', 'SUPER_ADMIN'),
        'push', exists (select 1 from public.push_subscriptions p where p.user_id = u.id)) order by u.name)
      from public.app_users u where u.is_retired is not true and u.is_suspended is not true and u.department is distinct from '퇴사자'
        and (upper(trim(coalesce(u.role, ''))) in ('ADMIN', 'SUPER_ADMIN') or u.id = any (v_crew))), '[]'));
end $$;

-- 호선을 저장합니다. p_viewers는 1.23과 1.24가 아직 보내므로 받기만 하고 쓰지 않습니다.
create or replace function public.ship_monitor_setup(p_key text, p_ship_no text default null, p_viewers text[] default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare m public.ship_monitors; v_other public.ship_monitors;
begin
  select * into m from public.ship_monitors where key_hash = sha256(convert_to(p_key, 'UTF8')) and revoked_at is null for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'KEY', 'error', '연결이 끊긴 PC입니다. 다시 연결해 주세요.'); end if;
  if p_ship_no is not null and p_ship_no is distinct from m.ship_no then
    if not exists (select 1 from public.ships where ship_no = p_ship_no) then
      return jsonb_build_object('ok', false, 'code', 'SHIP', 'error', '통합현장관리에 등록되지 않은 호선입니다.');
    end if;
    if exists (select 1 from public.ships s where s.ship_no = p_ship_no and public.ship_monitor_done(s.tank_status)) then
      return jsonb_build_object('ok', false, 'code', 'SHIP', 'error', '전 공정이 완료된 호선입니다. 목록을 새로 받아 주세요.');
    end if;
    select * into v_other from public.ship_monitors where ship_no = p_ship_no and revoked_at is null and id <> m.id for update;
    if found then
      if v_other.last_seen_at > now() - interval '10 minutes' then
        return jsonb_build_object('ok', false, 'code', 'SHIP_USED', 'error', '다른 PC가 이 호선으로 값을 보내고 있습니다.');
      end if;
      update public.ship_monitors set ship_no = null, running = false where id = v_other.id;   -- 더 쓰지 않는 PC에서 넘겨받습니다.
    end if;
    update public.ship_monitors set ship_no = p_ship_no, data = null where id = m.id;
  end if;
  return public.ship_monitor_info(p_key);
exception when unique_violation then
  return jsonb_build_object('ok', false, 'code', 'SHIP_USED', 'error', '다른 PC가 이 호선으로 값을 보내고 있습니다.');
end $$;

-- 완료된 호선의 값은 받지 않고, PC에 이유를 알립니다.
do $do$
declare
  v_def text := pg_get_functiondef('public.ship_monitor_send(text,boolean,jsonb,jsonb)'::regprocedure);
  v_old text := '  update public.ship_monitors set running = coalesce(p_running, false)';
begin
  if position(v_old in v_def) = 0 then raise exception '바꿀 부분을 찾지 못했습니다'; end if;
  execute replace(v_def, v_old, $a$  if exists (select 1 from public.ships s where s.ship_no = m.ship_no and public.ship_monitor_done(s.tank_status)) then
    return jsonb_build_object('ok', false, 'code', 'DONE', 'error', '전 공정이 완료된 호선이라 휴대폰으로 보내지 않습니다. 다른 호선번호를 골라 주세요.');
  end if;

$a$ || v_old);
end $do$;

-- 옮긴 뒤 쓰지 않는 표입니다.
drop table public.ship_monitor_viewers;

revoke all on function public.ship_monitor_done(jsonb), public.ship_monitor_open() from public, anon, authenticated, service_role;
grant execute on function public.ship_monitor_open() to service_role;
