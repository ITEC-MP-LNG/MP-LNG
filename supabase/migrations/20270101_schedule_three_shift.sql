-- 근무표 3교대(Day·Evening·Night) 지원. 기존 주간·야간 표기는 그대로 동작합니다.
do $$
declare
  v_def text := pg_get_functiondef('public.schedule_api(text,text,jsonb)'::regprocedure);
  v_pair text[];
begin
  foreach v_pair slice 1 in array array[
    ['d.value ~ ''^S\d{4} (주간|야간)$''', 'd.value ~ ''^S\d{4} (주간|야간|Day|Evening|Night)$'''],
    ['^(S\d{4} (주간|야간)|주간|야간|휴무)$', '^(S\d{4} (주간|야간|Day|Evening|Night)|주간|야간|휴무)$'],
    ['right(d.value, 2) as shift', 'split_part(d.value, '' '', 2) as shift'],
    ['d.value in (''S'' || (p ->> ''ship'') || '' 주간'', ''S'' || (p ->> ''ship'') || '' 야간'')', 'd.value ~ (''^S'' || (p ->> ''ship'') || '' (주간|야간|Day|Evening|Night)$'')']
  ] loop
    if (length(v_def) - length(replace(v_def, v_pair[1], ''))) / length(v_pair[1]) <> 1 then
      raise exception '바꿀 곳을 찾지 못했습니다: %', v_pair[1];
    end if;
    v_def := replace(v_def, v_pair[1], v_pair[2]);
  end loop;
  execute v_def;
end $$;
