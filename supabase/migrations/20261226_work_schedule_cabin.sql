-- 근무표: 업무 CABIN 화면용 조회(cabin), 공정 없는 파일을 올리면 기존 공정 유지
do $do$
declare
  v_def text := pg_get_functiondef('public.schedule_api(text,text,jsonb)'::regprocedure);
  v_pair text[];
begin
  foreach v_pair slice 1 in array array[
    ['chart = excluded.chart,', 'chart = case when excluded.chart = ''[]''::jsonb then s.chart else excluded.chart end,'],
    ['  elsif p_action = ''leave'' then' || chr(10),
     '  elsif p_action = ''cabin'' then
    -- 관리자 업무 화면: CABIN 근무만 돌려줍니다. 승인된 연차·대휴·휴무는 빼고, 반차는 표시합니다.
    if not v_admin then return jsonb_build_object(''error'', ''관리자만 조회할 수 있습니다.'', ''code'', 403); end if;
    v_month := coalesce(v_month, to_char(v_today, ''YYYY-MM''));
    return jsonb_build_object(''month'', v_month,
      ''months'', coalesce((select jsonb_agg(s.month order by s.month) from public.work_schedules s), ''[]''::jsonb),
      ''chart'', coalesce((select s.chart from public.work_schedules s where s.month = v_month), ''[]''::jsonb),
      ''crew'', coalesce((select jsonb_agg(jsonb_build_object(''day'', d.key::int, ''code'', d.value, ''name'', coalesce(u.name, r.sheet_name),
            ''half'', case when l.kind in (''오전반차'', ''오후반차'') then l.kind end) order by r.seq)
        from public.work_schedule_rows r cross join lateral jsonb_each_text(r.days) d
        left join public.app_users u on u.id::text = r.user_id
        left join public.work_schedule_leaves l on l.user_id = r.user_id and l.status = ''approved''
          and l.work_date = (v_month || ''-'' || lpad(d.key, 2, ''0''))::date
        where r.month = v_month and d.value ~ ''^S\d{4} (주간|야간)$'' and coalesce(l.kind, '''') not in (''연차'', ''대휴'', ''휴무'')), ''[]''::jsonb));

  elsif p_action = ''leave'' then' || chr(10)]
  ] loop
    if position(v_pair[1] in v_def) = 0 then raise exception '바꿀 부분을 찾지 못했습니다: %', v_pair[1]; end if;
    v_def := replace(v_def, v_pair[1], v_pair[2]);
  end loop;
  execute v_def;
end $do$;
