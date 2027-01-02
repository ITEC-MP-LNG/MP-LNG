-- 근무표: 권한자가 휴가 등록·취소 '내역'을 지울 수 있게 하고, 보여주는 기간을 14일에서 7일로 줄입니다. (등록된 휴가와 근무표는 바뀌지 않음)
do $do$
declare
  v_def text := pg_get_functiondef('public.schedule_api(text,text,jsonb)'::regprocedure);
  v_from text := '  elsif p_action = ''decide'' then' || chr(10);
begin
  if position('history-delete' in v_def) > 0 then return; end if;
  if position(v_from in v_def) = 0 then raise exception '바꿀 부분을 찾지 못했습니다'; end if;
  if position('interval ''14 days''' in v_def) = 0 then raise exception '기간을 찾지 못했습니다'; end if;
  v_def := replace(v_def, 'interval ''14 days''', 'interval ''7 days''');
  execute replace(v_def, v_from,
    '  elsif p_action = ''history-delete'' then
    if jsonb_typeof(p -> ''ids'') is distinct from ''array'' then
      return jsonb_build_object(''error'', ''지울 내역을 확인해 주세요.'', ''code'', 400);
    end if;
    delete from public.work_schedule_leave_log g where g.id::text in (select i.value from jsonb_array_elements_text(p -> ''ids'') i);
    return ''{}''::jsonb;

' || v_from);
end $do$;
