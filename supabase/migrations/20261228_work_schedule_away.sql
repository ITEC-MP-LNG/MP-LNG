-- 근무표의 교육·출장도 업무 배정에서 제외할 수 있게 업무 화면으로 보내 줍니다. (근무 상태는 근무중 그대로)
do $do$
declare
  v_def text := pg_get_functiondef('public.schedule_api(text,text,jsonb)'::regprocedure);
  v_from text := $a$x.code in ('오전반차', '오후반차')) or x.own = '근무'$a$;
begin
  if position('(교육|출장)$' in v_def) > 0 then return; end if;
  if position(v_from in v_def) = 0 then raise exception '바꿀 부분을 찾지 못했습니다'; end if;
  execute replace(v_def, v_from, $b$x.code in ('오전반차', '오후반차') or x.code ~ '(교육|출장)$') or x.own = '근무'$b$);
end $do$;
