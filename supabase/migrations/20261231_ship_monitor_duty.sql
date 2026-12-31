-- PC 프로그램이 로그인한 사람의 지금 근무 호선을 확인합니다. (자동 입력은 지금 근무자와 관리자만 사용)

-- 지금 근무자와 호선. 배 모니터링의 근무자 판정은 모두 이 함수를 씁니다.
create function public.ship_monitor_crew() returns table (ship_no text, user_id text)
language sql stable security definer set search_path = '' as $$
  select distinct c.code[1], r.user_id
  from public.ship_monitor_shift() s
  join public.work_schedule_rows r on r.month = to_char(s.work_date, 'YYYY-MM') and r.user_id is not null
  cross join lateral regexp_match(r.days ->> extract(day from s.work_date)::int::text, '^S(\d{4})(?: |S/T)(주간|야간)$') as c(code)
  left join public.work_schedule_leaves l on l.user_id = r.user_id and l.status = 'approved' and l.work_date = s.work_date
  where c.code[2] = s.shift
    and coalesce(l.kind, '') not in ('연차', '대휴', '휴무')
    and (l.kind is not null or not exists (select 1 from public.user_day_status x
      where x.user_id::text = r.user_id and x.status = '휴무' and x.status_date = s.work_date))
$$;

create or replace function public.ship_monitor_people() returns table (monitor_id uuid, user_id text, name text, crew boolean)
language sql stable security definer set search_path = '' as $$
  with o as (select * from public.ship_monitor_open())
  select p.monitor_id, u.id::text, coalesce(u.name, '')::text, bool_or(p.crew)
  from (select o.monitor_id, c.user_id, true as crew from o join public.ship_monitor_crew() c on c.ship_no = o.ship_no
    union all select o.monitor_id, a.user_id, false from o join public.ship_monitor_admins a on a.ship_no = o.ship_no) p
  join public.app_users u on u.id = p.user_id
  where u.is_retired is not true and u.is_suspended is not true and u.department is distinct from '퇴사자'
    and (p.crew or upper(trim(coalesce(u.role, ''))) in ('ADMIN', 'SUPER_ADMIN'))
  group by p.monitor_id, u.id, u.name
$$;

-- ships는 근무표 그대로라 전 공정이 완료된 호선도 나옵니다. 정지, 퇴사했거나 없는 아이디는 active가 false입니다.
create function public.ship_monitor_duty(p_key text, p_user text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare u public.app_users; s record; v_active boolean;
begin
  if not exists (select 1 from public.ship_monitors where key_hash = sha256(convert_to(p_key, 'UTF8')) and revoked_at is null) then
    return jsonb_build_object('ok', false, 'code', 'KEY', 'error', '연결이 끊긴 PC입니다. 다시 연결해 주세요.');
  end if;
  select * into u from public.app_users where id = p_user;
  v_active := found and u.is_retired is not true and u.is_suspended is not true and u.department is distinct from '퇴사자';
  select * into s from public.ship_monitor_shift();
  return jsonb_build_object('ok', true, 'active', v_active,
    'admin', v_active and upper(trim(coalesce(u.role, ''))) in ('ADMIN', 'SUPER_ADMIN'),
    'ships', case when v_active then coalesce((select jsonb_agg(c.ship_no order by c.ship_no) from public.ship_monitor_crew() c where c.user_id = p_user), '[]') else '[]' end,
    'shift', jsonb_build_object('name', s.shift, 'from', s.starts_at, 'to', s.ends_at),
    'left', ceil(extract(epoch from s.ends_at - now()))::int);
end $$;

revoke all on function public.ship_monitor_crew(), public.ship_monitor_duty(text, text) from public, anon, authenticated, service_role;
grant execute on function public.ship_monitor_duty(text, text) to anon, authenticated;
