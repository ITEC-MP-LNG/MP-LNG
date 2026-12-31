-- 끝난 알람이 같은 id로 다시 이어지면(ended:false) 끝 표시를 지웁니다. 이미 확인한 사람에게는 다시 알리지 않습니다.
do $do$
declare
  v_def text := pg_get_functiondef('public.ship_monitor_send(text,boolean,jsonb,jsonb)'::regprocedure);
  v_old text := 'ended_at = coalesce(a.ended_at, excluded.ended_at)';
begin
  if position(v_old in v_def) = 0 then raise exception '바꿀 부분을 찾지 못했습니다'; end if;
  execute replace(v_def, v_old, 'ended_at = case when excluded.ended_at is not null then coalesce(a.ended_at, excluded.ended_at) end');
end $do$;
