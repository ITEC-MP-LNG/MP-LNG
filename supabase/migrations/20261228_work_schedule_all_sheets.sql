-- 근무표: 연차·반차·대휴는 이번 달과 다음 달만 등록할 수 있게 하고, 엑셀의 모든 달을 한 번에 저장합니다.
do $do$
declare
  v_def text := pg_get_functiondef('public.schedule_api(text,text,jsonb)'::regprocedure);
  v_from text := '    if v_kind in (''연차'', ''오전반차'', ''오후반차'', ''대휴'') and (extract(isodow from v_date) >= 6';
begin
  if position('이번 달과 다음 달' in v_def) > 0 then return; end if;
  if position(v_from in v_def) = 0 then raise exception '바꿀 부분을 찾지 못했습니다'; end if;
  execute replace(v_def, v_from, '    if (v_target = v_actor.id and coalesce(v_kind, '''') not in (''휴무'', ''근무'') or v_kind in (''연차'', ''오전반차'', ''오후반차'', ''대휴''))
      and (v_date < date_trunc(''month'', v_today)::date or v_date >= (date_trunc(''month'', v_today) + interval ''2 months'')::date) then
      return jsonb_build_object(''error'', ''연차·반차·대휴는 이번 달과 다음 달만 등록·취소할 수 있습니다.'', ''code'', 409);
    end if;
' || v_from);
end $do$;

-- 여러 달을 한 번에 저장합니다. 한 달이라도 문제가 있으면 전부 저장하지 않습니다.
create or replace function public.schedule_upload_many(p_actor text, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_item jsonb;
  v_one jsonb;
  v_error jsonb;
begin
  if jsonb_typeof(p -> 'items') is distinct from 'array' or jsonb_array_length(p -> 'items') not between 1 and 36 then
    return jsonb_build_object('error', '올릴 달을 선택해 주세요.', 'code', 400);
  end if;
  begin
    for v_item in select value from jsonb_array_elements(p -> 'items') loop
      v_one := public.schedule_api(p_actor, 'upload', v_item);
      if v_one ? 'error' then
        v_error := v_one || jsonb_build_object('error', coalesce(v_item ->> 'month', '') || ' ' || (v_one ->> 'error'));
        raise exception using errcode = 'P0001', message = 'UPLOAD_FAILED';
      end if;
    end loop;
  exception when raise_exception then
    if v_error is null then raise; end if;
    return v_error;
  end;
  return jsonb_build_object('count', jsonb_array_length(p -> 'items'));
end $$;
revoke all on function public.schedule_upload_many(text, jsonb) from public, anon, authenticated;
grant execute on function public.schedule_upload_many(text, jsonb) to service_role;
