-- 근무표: 호선별 근무자 검색(ship)과, 관리자 화면의 공휴일 근무 표시에 쓸 공휴일을 추가합니다.
do $do$
declare
  v_def text := pg_get_functiondef('public.schedule_api(text,text,jsonb)'::regprocedure);
  v_info text := $a$      'info', (select jsonb_build_object('source', s.source_name$a$;
  v_off text := $a$  elsif p_action = 'offdays' then
$a$;
begin
  if position('p_action = ''ship''' in v_def) > 0 then return; end if;
  if position(v_info in v_def) = 0 or position(v_off in v_def) = 0 then raise exception '바꿀 부분을 찾지 못했습니다'; end if;
  v_def := replace(v_def, v_info, $b$      'holidays', coalesce((select jsonb_agg(h.holiday_date) from public.cert_holidays h
        where h.holiday_date >= v_date and h.holiday_date < v_date + interval '1 month'), '[]'::jsonb),
$b$ || v_info);
  execute replace(v_def, v_off, $b$  elsif p_action = 'ship' then
    -- 올라온 모든 달에서 그 호선 CABIN 근무자를 찾습니다. 승인된 연차·대휴·휴무는 빼고, 반차는 표시합니다.
    if not v_admin and not v_manager then return jsonb_build_object('error', '관리자만 조회할 수 있습니다.', 'code', 403); end if;
    if coalesce(p ->> 'ship', '') !~ '^\d{4}$' then return jsonb_build_object('error', '호선 번호 4자리를 입력해 주세요.', 'code', 400); end if;
    return jsonb_build_object('crew', coalesce((
      select jsonb_agg(jsonb_build_object('date', x.work_date, 'shift', x.shift, 'name', x.name,
          'half', case when l.kind in ('오전반차', '오후반차') then l.kind end) order by x.work_date, x.seq)
      from (select (r.month || '-' || lpad(d.key, 2, '0'))::date as work_date, right(d.value, 2) as shift, r.seq, r.user_id, coalesce(u.name, r.sheet_name) as name
        from public.work_schedule_rows r cross join lateral jsonb_each_text(r.days) d
        left join public.app_users u on u.id::text = r.user_id
        where d.value in ('S' || (p ->> 'ship') || ' 주간', 'S' || (p ->> 'ship') || ' 야간')) x
      left join public.work_schedule_leaves l on l.user_id = x.user_id and l.status = 'approved' and l.work_date = x.work_date
      where coalesce(l.kind, '') not in ('연차', '대휴', '휴무')
        and (l.kind is not null or not exists (select 1 from public.user_day_status s
          where s.user_id::text = x.user_id and s.status = '휴무' and s.status_date = x.work_date))), '[]'::jsonb));

$b$ || v_off);
end $do$;
