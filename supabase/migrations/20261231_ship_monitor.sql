-- 배 모니터링: 현장 PC의 Pressure Monitoring System이 보낸 현재 값과 알람을 휴대폰에서 봅니다. 기존 표는 바꾸지 않습니다.
--  PC      : 공개 키 + PC마다 발급한 연결 키로 ship_monitor_info / setup / send 만 부를 수 있습니다. 표는 직접 읽고 쓸 수 없습니다.
--  앱 서버 : service_role 로 읽고, 확인은 ship_monitor_ack, 보낼 알림은 ship_monitor_claim 을 씁니다.
--  1분마다 : ship_monitor_tick 이 연결 끊김을 확인하고, 확인하지 않은 알람이 있으면 앱 서버에 알림을 보내라고 합니다.
create extension if not exists pg_net with schema extensions;

create table public.ship_monitors (
  id uuid primary key default gen_random_uuid(),
  key_hash bytea not null unique,            -- 연결 키는 저장하지 않고 sha256만 둡니다.
  ship_no text,
  running boolean not null default false,    -- 자동 입력 중. 켜져 있을 때만 연결 끊김을 알립니다.
  data jsonb,
  last_seen_at timestamptz,
  created_by text not null,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create unique index ship_monitors_ship on public.ship_monitors (ship_no) where revoked_at is null;

create table public.ship_monitor_viewers (
  monitor_id uuid not null references public.ship_monitors(id) on delete cascade,
  user_id text not null,
  primary key (monitor_id, user_id)
);

create table public.ship_monitor_alarms (
  id uuid primary key default gen_random_uuid(),
  monitor_id uuid not null references public.ship_monitors(id) on delete cascade,
  ship_no text,
  kind text not null check (kind in ('pc', 'offline', 'stop')),
  message text not null,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  pc_acked_at timestamptz,                   -- 현장 PC에서 확인한 시각
  recipients text[] not null default '{}',   -- 알람이 났을 때 볼 사람
  acks jsonb not null default '{}',          -- {아이디: {name, at}}
  last_push_at timestamptz,
  created_at timestamptz not null default now()
);
create index ship_monitor_alarms_list on public.ship_monitor_alarms (monitor_id, created_at desc);

alter table public.ship_monitors enable row level security;
alter table public.ship_monitor_viewers enable row level security;
alter table public.ship_monitor_alarms enable row level security;
revoke all on public.ship_monitors, public.ship_monitor_viewers, public.ship_monitor_alarms from anon, authenticated;
grant select, insert, update, delete on public.ship_monitors, public.ship_monitor_viewers, public.ship_monitor_alarms to service_role;

-- 지금 알림을 받아야 하는 (알람, 사람). 연결 끊김은 다시 이어지면 멈추고, 종료 안내는 한 번만 보냅니다.
create function public.ship_monitor_pending()
returns table (alarm_id uuid, monitor_id uuid, user_id text, last_push_at timestamptz)
language sql stable set search_path = '' as $$
  select a.id, a.monitor_id, v.user_id, a.last_push_at
  from public.ship_monitor_alarms a
  join public.ship_monitors m on m.id = a.monitor_id and m.revoked_at is null
  join public.ship_monitor_viewers v on v.monitor_id = a.monitor_id and v.user_id = any (a.recipients)
  join public.app_users u on u.id = v.user_id
  where not a.acks ? v.user_id
    and (a.kind = 'pc' or (a.kind = 'offline' and a.ended_at is null) or (a.kind = 'stop' and a.last_push_at is null))
    and u.is_retired is not true and u.is_suspended is not true and u.department is distinct from '퇴사자'
$$;

-- 앱 서버에 알림을 보내라고 합니다. 운영에 합칠 때 이 주소를 https://mp-lng.vercel.app 으로 바꿉니다.
create function public.ship_monitor_dispatch() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.ship_monitor_pending() p where p.last_push_at is null or p.last_push_at < now() - interval '50 seconds') then
    perform net.http_post(url := 'https://mp-lng-git-test-vent10.vercel.app/api/ship-monitor/notify', body := '{}'::jsonb, timeout_milliseconds := 20000);
  end if;
exception when others then
  raise warning 'ship_monitor_dispatch: %', sqlerrm;   -- 알림 요청이 실패해도 값 저장은 되어야 합니다. 1분 뒤 다시 시도합니다.
end $$;

create function public.ship_monitor_raise(p_monitor uuid, p_ship text, p_kind text, p_message text) returns void
language sql set search_path = '' as $$
  insert into public.ship_monitor_alarms (monitor_id, ship_no, kind, message, recipients)
  values (p_monitor, p_ship, p_kind, p_message,
    array(select v.user_id from public.ship_monitor_viewers v where v.monitor_id = p_monitor))
$$;

create function public.ship_monitor_info(p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare m public.ship_monitors;
begin
  select * into m from public.ship_monitors where key_hash = sha256(convert_to(p_key, 'UTF8')) and revoked_at is null;
  if not found then return jsonb_build_object('ok', false, 'code', 'KEY', 'error', '연결이 끊긴 PC입니다. 다시 연결해 주세요.'); end if;
  return jsonb_build_object('ok', true, 'ship_no', m.ship_no,
    'viewers', coalesce((select jsonb_agg(v.user_id order by v.user_id) from public.ship_monitor_viewers v where v.monitor_id = m.id), '[]'),
    'ships', coalesce((select jsonb_agg(jsonb_build_object('ship_no', s.ship_no, 'ship_name', s.ship_name) order by s.ship_no) from public.ships s), '[]'),
    'users', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'name', u.name, 'department', coalesce(u.department, ''),
        'push', exists (select 1 from public.push_subscriptions p where p.user_id = u.id)) order by u.name)
      from public.app_users u where u.is_retired is not true and u.is_suspended is not true and u.department is distinct from '퇴사자'), '[]'));
end $$;

-- 호선과 볼 사람을 저장합니다. null 인 항목은 그대로 둡니다.
create function public.ship_monitor_setup(p_key text, p_ship_no text default null, p_viewers text[] default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare m public.ship_monitors; v_ids text[]; v_other public.ship_monitors;
begin
  select * into m from public.ship_monitors where key_hash = sha256(convert_to(p_key, 'UTF8')) and revoked_at is null for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'KEY', 'error', '연결이 끊긴 PC입니다. 다시 연결해 주세요.'); end if;
  if p_viewers is not null then
    v_ids := array(select distinct x from unnest(p_viewers) x where x is not null);
    if cardinality(v_ids) > 8 then return jsonb_build_object('ok', false, 'code', 'VIEWERS', 'error', '볼 사람은 8명까지 고를 수 있습니다.'); end if;
    if (select count(*) from public.app_users u where u.id = any (v_ids) and u.is_retired is not true and u.is_suspended is not true
        and u.department is distinct from '퇴사자') <> cardinality(v_ids) then
      return jsonb_build_object('ok', false, 'code', 'USER', 'error', '쓸 수 없는 아이디가 있습니다. 목록을 다시 불러와 주세요.');
    end if;
  end if;
  if p_ship_no is not null and p_ship_no is distinct from m.ship_no then
    if not exists (select 1 from public.ships where ship_no = p_ship_no) then
      return jsonb_build_object('ok', false, 'code', 'SHIP', 'error', '통합현장관리에 등록되지 않은 호선입니다.');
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
  if p_viewers is not null then
    delete from public.ship_monitor_viewers v where v.monitor_id = m.id and v.user_id <> all (v_ids);
    insert into public.ship_monitor_viewers select m.id, x from unnest(v_ids) x on conflict do nothing;
    -- 새로 고른 사람도 아직 이어지는 알람은 받습니다.
    update public.ship_monitor_alarms a set recipients = array(select distinct x from unnest(a.recipients || v_ids) x)
      where a.monitor_id = m.id and a.ended_at is null and a.kind <> 'stop';
  end if;
  return public.ship_monitor_info(p_key);
exception when unique_violation then
  return jsonb_build_object('ok', false, 'code', 'SHIP_USED', 'error', '다른 PC가 이 호선으로 값을 보내고 있습니다.');
end $$;

-- 현재 값과 알람. p_alarms: [{id, text, at, acked, ended}]. 같은 id를 다시 보내면 확인과 끝 표시만 고칩니다.
create function public.ship_monitor_send(p_key text, p_running boolean, p_data jsonb default null, p_alarms jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare m public.ship_monitors; v_new int;
begin
  if octet_length(p_data::text) > 20000 or octet_length(p_alarms::text) > 60000 then
    return jsonb_build_object('ok', false, 'code', 'SIZE', 'error', '보낸 내용이 너무 큽니다.');
  end if;
  select * into m from public.ship_monitors where key_hash = sha256(convert_to(p_key, 'UTF8')) and revoked_at is null for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'KEY', 'error', '연결이 끊긴 PC입니다. 다시 연결해 주세요.'); end if;
  if m.ship_no is null then return jsonb_build_object('ok', false, 'code', 'NO_SHIP', 'error', '호선을 먼저 선택해 주세요.'); end if;

  update public.ship_monitors set running = coalesce(p_running, false), data = coalesce(p_data, data), last_seen_at = now() where id = m.id;
  update public.ship_monitor_alarms set ended_at = now() where monitor_id = m.id and kind = 'offline' and ended_at is null;
  if m.running and not coalesce(p_running, false) then
    perform public.ship_monitor_raise(m.id, m.ship_no, 'stop', '자동 입력이 꺼졌습니다. 다시 켜기 전에는 알람이 오지 않습니다.');
  end if;

  insert into public.ship_monitor_alarms as a (id, monitor_id, ship_no, kind, message, started_at, pc_acked_at, ended_at, recipients)
  select distinct on (x.id) x.id, m.id, m.ship_no, 'pc', left(coalesce(x.text, '이상'), 300), coalesce(x.at, now()),
    case when x.acked then now() end, case when x.ended then now() end,
    array(select v.user_id from public.ship_monitor_viewers v where v.monitor_id = m.id)
  from jsonb_to_recordset(coalesce(p_alarms, '[]')) as x(id uuid, text text, at timestamptz, acked boolean, ended boolean)
  where x.id is not null
  on conflict (id) do update set pc_acked_at = coalesce(a.pc_acked_at, excluded.pc_acked_at), ended_at = coalesce(a.ended_at, excluded.ended_at)
    where a.monitor_id = m.id;

  select count(*) into v_new from public.ship_monitor_alarms where monitor_id = m.id and last_push_at is null and created_at = now();
  if v_new > 0 then perform public.ship_monitor_dispatch(); end if;
  return jsonb_build_object('ok', true, 'ship_no', m.ship_no);
end $$;

-- 보낼 알림을 가져가며 보낸 시각을 적습니다. 한 배의 알람은 사람마다 한 통으로 모읍니다.
create function public.ship_monitor_claim() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_result jsonb; v_ids uuid[]; v_monitors uuid[];
begin
  perform pg_advisory_xact_lock(hashtext('ship_monitor_claim'));
  select array_agg(distinct p.monitor_id) into v_monitors from public.ship_monitor_pending() p
    where p.last_push_at is null or p.last_push_at < now() - interval '50 seconds';
  if v_monitors is null then return '[]'; end if;
  with p as (select * from public.ship_monitor_pending() x where x.monitor_id = any (v_monitors)),
  g as (
    select p.user_id, p.monitor_id, a.ship_no, count(*) as n, (array_agg(a.message order by a.started_at desc))[1] as message,
      min(a.started_at) as since, (array_agg(a.kind order by a.started_at desc))[1] as kind, array_agg(a.id) as ids
    from p join public.ship_monitor_alarms a on a.id = p.alarm_id group by p.user_id, p.monitor_id, a.ship_no)
  select jsonb_agg(to_jsonb(g) - 'ids'), (select array_agg(distinct i) from g g2, unnest(g2.ids) i) into v_result, v_ids from g;
  update public.ship_monitor_alarms set last_push_at = now() where id = any (v_ids);
  return coalesce(v_result, '[]');
end $$;

create function public.ship_monitor_ack(p_monitor uuid, p_user text, p_name text, p_ids uuid[]) returns void
language sql security definer set search_path = '' as $$
  update public.ship_monitor_alarms set acks = acks || jsonb_build_object(p_user, jsonb_build_object('name', p_name, 'at', now()))
  where monitor_id = p_monitor and id = any (p_ids) and not acks ? p_user
$$;

create function public.ship_monitor_tick() returns void
language plpgsql security definer set search_path = '' as $$
declare m record;
begin
  for m in select s.id, s.ship_no, s.last_seen_at from public.ship_monitors s
    where s.revoked_at is null and s.running and s.last_seen_at < now() - interval '3 minutes'
      and not exists (select 1 from public.ship_monitor_alarms a where a.monitor_id = s.id and a.kind = 'offline' and a.ended_at is null)
  loop
    perform public.ship_monitor_raise(m.id, m.ship_no, 'offline',
      to_char(m.last_seen_at at time zone 'Asia/Seoul', 'HH24:MI') || '부터 현장 PC의 값이 오지 않습니다. PC, 와이파이 에그, 전원을 확인해 주세요.');
  end loop;
  perform public.ship_monitor_dispatch();
  -- 1분마다 도는 작업의 실행 기록이 쌓이지 않게 하루 지난 것은 지웁니다. (이 작업의 기록만)
  delete from cron.job_run_details d using cron.job j where j.jobid = d.jobid and j.jobname = 'ship-monitor-tick' and d.end_time < now() - interval '1 day';
end $$;

revoke all on function public.ship_monitor_pending(), public.ship_monitor_dispatch(), public.ship_monitor_raise(uuid, text, text, text),
  public.ship_monitor_info(text), public.ship_monitor_setup(text, text, text[]), public.ship_monitor_send(text, boolean, jsonb, jsonb),
  public.ship_monitor_claim(), public.ship_monitor_ack(uuid, text, text, uuid[]), public.ship_monitor_tick() from public, anon, authenticated, service_role;
grant execute on function public.ship_monitor_info(text), public.ship_monitor_setup(text, text, text[]),
  public.ship_monitor_send(text, boolean, jsonb, jsonb) to anon;
grant execute on function public.ship_monitor_claim(), public.ship_monitor_ack(uuid, text, text, uuid[]) to service_role;

select cron.schedule('ship-monitor-tick', '* * * * *', 'select public.ship_monitor_tick()');
