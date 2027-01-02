-- 근무표 기준 휴무: 업무 자동 제외·날짜별 휴무 달력·전체 근무표가 같은 내용을 보게 합니다.
--  cabin   : rest(직원별 휴무·연차·대휴·반차 날짜)를 함께 돌려주고, 날짜별 휴무로 표시된 사람은 CABIN 편성에서 뺍니다.
--  manage  : 날짜별 휴무로 표시한 날을 '휴무'로 함께 보여줍니다.
--  offdays : 한 사람의 근무표 휴무 날짜 (인사관리의 날짜별 휴무 달력용)
--  set-days, set-cabin : 담당자가 근무로 고친 날은 날짜별 휴무 표시를 지웁니다.
do $do$
declare
  v_def text := pg_get_functiondef('public.schedule_api(text,text,jsonb)'::regprocedure);
  v_pair text[];
begin
  if position('offdays' in v_def) > 0 then return; end if;
  foreach v_pair slice 1 in array array[
    [$a$      'crew', coalesce((select jsonb_agg($a$,
     $b$      'rest', coalesce((select jsonb_object_agg(y.user_id, y.days) from (
          select x.user_id, jsonb_object_agg(x.day, x.code) as days from (
            select coalesce(b.user_id, l.user_id) as user_id, coalesce(b.day, l.day) as day, coalesce(l.kind, b.code) as code, l.kind as own
            from (select r.user_id, d.key::int as day, d.value as code from public.work_schedule_rows r cross join lateral jsonb_each_text(r.days) d
                where r.month = v_month and r.user_id is not null) b
            full join (select w.user_id, extract(day from w.work_date)::int as day, w.kind from public.work_schedule_leaves w
                where w.status = 'approved' and to_char(w.work_date, 'YYYY-MM') = v_month) l on l.user_id = b.user_id and l.day = b.day) x
          where x.code in ('휴무', '턴', '연차', '대휴', '오전반차', '오후반차') or x.own = '근무'
          group by x.user_id) y), '{}'::jsonb),
      'crew', coalesce((select jsonb_agg($b$],
    [$a$and coalesce(l.kind, '') not in ('연차', '대휴', '휴무')), '[]'::jsonb));$a$,
     $b$and coalesce(l.kind, '') not in ('연차', '대휴', '휴무')
          and (l.kind is not null or not exists (select 1 from public.user_day_status s where s.user_id::text = r.user_id and s.status = '휴무'
            and s.status_date = (v_month || '-' || lpad(d.key, 2, '0'))::date))), '[]'::jsonb));

  elsif p_action = 'offdays' then
    v_target := coalesce(p ->> 'userId', v_actor.id);
    if v_target <> v_actor.id and not v_manager and not v_admin and not (v_actor.role in ('TEAM_LEADER', 'TEAMLEADER', 'LEADER')
      and exists (select 1 from public.app_users u where u.id::text = v_target and coalesce(u.department::text, '') = coalesce(v_actor.department, ''))) then
      return jsonb_build_object('error', '본인 또는 소속 팀원만 볼 수 있습니다.', 'code', 403);
    end if;
    return jsonb_build_object(
      'months', coalesce((select jsonb_agg(r.month) from public.work_schedule_rows r where r.user_id = v_target), '[]'::jsonb),
      'days', coalesce((select jsonb_object_agg(x.day, x.code) from (
          select (r.month || '-' || lpad(d.key, 2, '0')) as day, coalesce(l.kind, d.value) as code
          from public.work_schedule_rows r cross join lateral jsonb_each_text(r.days) d
          left join public.work_schedule_leaves l on l.user_id = r.user_id and l.status = 'approved' and l.work_date = (r.month || '-' || lpad(d.key, 2, '0'))::date
          where r.user_id = v_target) x where x.code in ('휴무', '턴', '연차', '대휴', '오전반차', '오후반차')), '{}'::jsonb));$b$],
    [$a$and (v_manager or l.status = 'approved')), '[]'::jsonb),$a$,
     $b$and (v_manager or l.status = 'approved')), '[]'::jsonb)
        || coalesce((select jsonb_agg(jsonb_build_object('userId', s.user_id, 'date', s.status_date, 'kind', '휴무', 'status', 'approved'))
          from public.user_day_status s where s.status = '휴무' and s.status_date >= v_date and s.status_date < v_date + interval '1 month'
            and not exists (select 1 from public.work_schedule_leaves l where l.user_id = s.user_id::text and l.work_date = s.status_date)), '[]'::jsonb),$b$],
    [$a$      delete from public.work_schedule_leaves l where l.user_id = v_row.user_id and l.work_date = v_date;$a$,
     $b$      delete from public.work_schedule_leaves l where l.user_id = v_row.user_id and l.work_date = v_date;
      if v_item ->> 'code' <> '휴무' then
        delete from public.user_day_status s where s.user_id::text = v_row.user_id and s.status_date = v_date and s.status = '휴무';
      end if;$b$],
    [$a$        and l.work_date in (select (v_row.month || '-' || lpad(d.key, 2, '0'))::date from jsonb_each(p -> 'days') d);$a$,
     $b$        and l.work_date in (select (v_row.month || '-' || lpad(d.key, 2, '0'))::date from jsonb_each(p -> 'days') d);
      delete from public.user_day_status s where s.user_id::text = v_row.user_id and s.status = '휴무'
        and s.status_date in (select (v_row.month || '-' || lpad(d.key, 2, '0'))::date from jsonb_each_text(p -> 'days') d
          where coalesce(d.value, '') not in ('휴무', '턴', '연차', '대휴'));$b$]
  ] loop
    if position(v_pair[1] in v_def) = 0 then raise exception '바꿀 부분을 찾지 못했습니다: %', v_pair[1]; end if;
    v_def := replace(v_def, v_pair[1], v_pair[2]);
  end loop;
  execute v_def;
end $do$;

-- 본인 휴가를 여러 날짜에 한 번에 등록·취소합니다. 하루라도 안 되면 전부 저장하지 않고, 알림은 한 번만 보냅니다.
create or replace function public.schedule_leave_many(p_actor text, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_date text;
  v_one jsonb;
  v_leaves jsonb := '[]'::jsonb;
  v_notify jsonb;
  v_dates jsonb := '[]'::jsonb;
  v_kinds text[] := '{}';
begin
  if jsonb_typeof(p -> 'dates') is distinct from 'array' or jsonb_array_length(p -> 'dates') not between 1 and 31 then
    return jsonb_build_object('error', '날짜를 선택해 주세요.', 'code', 400);
  end if;
  for v_date in select distinct i.value from jsonb_array_elements_text(p -> 'dates') i order by 1 loop
    v_one := public.schedule_api(p_actor, 'leave', jsonb_build_object('date', v_date, 'kind', p -> 'kind'));
    if v_one ? 'error' then raise exception using errcode = 'P0001', message = 'LEAVE_FAILED', detail = v_one::text, hint = v_date; end if;
    if jsonb_typeof(v_one -> 'leave') = 'object' then v_leaves := v_leaves || (v_one -> 'leave'); end if;
    if jsonb_typeof(v_one -> 'notify') = 'object' then
      v_notify := v_one -> 'notify';
      v_dates := v_dates || jsonb_build_array(v_date);
      v_kinds := v_kinds || (v_notify ->> 'kind');
    end if;
  end loop;
  return jsonb_build_object('leaves', v_leaves, 'notify', case when v_notify is not null then v_notify || jsonb_build_object('dates', v_dates,
    'kind', case when (select count(distinct k) from unnest(v_kinds) k) > 1 then '휴가' else v_kinds[1] end) end);
exception when raise_exception then
  declare v_detail text; v_hint text;
  begin
    if sqlerrm <> 'LEAVE_FAILED' then raise; end if;
    get stacked diagnostics v_detail = pg_exception_detail, v_hint = pg_exception_hint;
    return jsonb_build_object('error', substr(v_hint, 6, 5) || ': ' || (v_detail::jsonb ->> 'error'), 'code', (v_detail::jsonb ->> 'code')::int);
  end;
end $$;
revoke all on function public.schedule_leave_many(text, jsonb) from public, anon, authenticated;
grant execute on function public.schedule_leave_many(text, jsonb) to service_role;
