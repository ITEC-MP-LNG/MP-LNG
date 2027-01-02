-- 근무표: CABIN 화면에서 인원 수정(set-cabin), 토·일·공휴일에는 연차·반차·대휴 신청 없음
do $do$
declare
  v_def text := pg_get_functiondef('public.schedule_api(text,text,jsonb)'::regprocedure);
  v_pair text[];
begin
  foreach v_pair slice 1 in array array[
    ['return jsonb_build_object(''month'', v_month,', 'return jsonb_build_object(''manager'', v_manager, ''month'', v_month,'],
    ['return jsonb_build_object(''manager'', v_manager, ''months'', v_months, ''month'', v_month,',
     'return jsonb_build_object(''manager'', v_manager, ''months'', v_months, ''month'', v_month,
        ''holidays'', coalesce((select jsonb_agg(h.holiday_date) from public.cert_holidays h
          where h.holiday_date >= v_date and h.holiday_date < v_date + interval ''1 month''), ''[]''::jsonb),'],
    ['    if v_kind is null then' || chr(10),
     '    if v_kind in (''연차'', ''오전반차'', ''오후반차'', ''대휴'') and (extract(isodow from v_date) >= 6
      or exists (select 1 from public.cert_holidays h where h.holiday_date = v_date)) then
      return jsonb_build_object(''error'', ''토·일요일과 공휴일에는 신청할 수 없습니다.'', ''code'', 400);
    end if;
    if v_kind is null then' || chr(10)],
    ['  elsif p_action = ''decide'' then' || chr(10),
     '  elsif p_action = ''set-cabin'' then
    -- CABIN 화면에서 하루치 인원을 고칩니다. 그 사이 다른 사람이 바꾼 근무가 있으면 저장하지 않습니다.
    if v_month is null or coalesce(p ->> ''day'', '''') !~ ''^([1-9]|[12]\d|3[01])$'' or jsonb_typeof(p -> ''changes'') is distinct from ''array''
      or jsonb_array_length(p -> ''changes'') not between 1 and 100 then
      return jsonb_build_object(''error'', ''변경할 인원을 확인해 주세요.'', ''code'', 400);
    end if;
    v_date := (v_month || ''-'' || lpad(p ->> ''day'', 2, ''0''))::date;
    perform 1 from public.work_schedule_rows r where r.month = v_month for update;
    for v_item in select value from jsonb_array_elements(p -> ''changes'') loop
      if coalesce(v_item ->> ''code'', '''') !~ ''^(S\d{4} (주간|야간)|주간|야간|휴무)$'' then
        return jsonb_build_object(''error'', ''근무 구분을 확인해 주세요.'', ''code'', 400);
      end if;
      if not exists (select 1 from public.work_schedule_rows r where r.id = (v_item ->> ''rowId'')::uuid and r.month = v_month
          and coalesce(r.days ->> (p ->> ''day''), '''') = coalesce(v_item ->> ''from'', '''')) then
        return jsonb_build_object(''error'', ''그 사이 근무표가 변경되었습니다. 창을 닫고 다시 열어 주세요.'', ''code'', 409);
      end if;
    end loop;
    for v_item in select value from jsonb_array_elements(p -> ''changes'') loop
      update public.work_schedule_rows r set days = r.days || jsonb_build_object(p ->> ''day'', v_item ->> ''code'')
        where r.id = (v_item ->> ''rowId'')::uuid returning * into v_row;
      delete from public.work_schedule_leaves l where l.user_id = v_row.user_id and l.work_date = v_date;
    end loop;
    update public.work_schedules set updated_by = v_actor.id, updated_at = now() where month = v_month;
    return ''{}''::jsonb;

  elsif p_action = ''decide'' then' || chr(10)]
  ] loop
    if position(v_pair[1] in v_def) = 0 then raise exception '바꿀 부분을 찾지 못했습니다: %', v_pair[1]; end if;
    v_def := replace(v_def, v_pair[1], v_pair[2]);
  end loop;
  execute v_def;
end $do$;
