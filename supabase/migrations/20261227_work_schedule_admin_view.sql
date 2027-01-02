-- 근무표: 보기·다운로드는 관리자 전체, 업로드·수정·휴가 승인은 권한을 받은 사람만(기존 그대로)
-- 권한이 없는 관리자에게는 승인 대기 목록과 권한자 목록을 보내지 않습니다.
do $do$
declare
  v_def text := pg_get_functiondef('public.schedule_api(text,text,jsonb)'::regprocedure);
  v_pair text[];
begin
  foreach v_pair slice 1 in array array[
    ['    if p_action = ''manage'' and not v_manager then' || chr(10) || '      return jsonb_build_object(''error'', ''근무표 관리 권한이 없습니다.''',
     '    if p_action = ''manage'' and not v_manager and not v_admin then' || chr(10) || '      return jsonb_build_object(''error'', ''관리자만 볼 수 있습니다.'''],
    ['return jsonb_build_object(''months'', v_months,', 'return jsonb_build_object(''manager'', v_manager, ''months'', v_months,'],
    ['from public.work_schedule_managers m),', 'from public.work_schedule_managers m where v_manager),'],
    ['interval ''1 month''), ''[]''::jsonb),' || chr(10) || '      ''pending''',
     'interval ''1 month'' and (v_manager or l.status = ''approved'')), ''[]''::jsonb),' || chr(10) || '      ''pending'''],
    ['where l.status = ''pending''), ''[]''', 'where l.status = ''pending'' and v_manager), ''[]'''],
    ['where r.user_id is not null' || chr(10) || '          group by', 'where r.user_id is not null and v_manager' || chr(10) || '          group by']
  ] loop
    if position(v_pair[1] in v_def) = 0 then raise exception '바꿀 부분을 찾지 못했습니다: %', v_pair[1]; end if;
    v_def := replace(v_def, v_pair[1], v_pair[2]);
  end loop;
  execute v_def;
end $do$;
