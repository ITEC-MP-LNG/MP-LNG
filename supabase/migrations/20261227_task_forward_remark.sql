-- 비고를 이미 등록된 예정 업무의 '업무 내용' 끝에 덧붙입니다. (/api/tasks의 forward-remark 전용)
--  sourceId + taskIds    : 업무 비고를 예정 업무로 (관리자, 또는 그 업무에 배정된 직원)
--  transferIds + taskIds : 대기 중인 전달 비고를 예정 업무로 넣고 대기 목록에서 지움 (관리자만)
-- 화면이 보낸 글이 아니라 DB에 저장된 비고만 쓰며, 업무 내용 덧붙이기 외에 다른 항목은 바꾸지 않습니다.
create or replace function public.task_forward_remark(p_actor text, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor record;
  v_admin boolean;
  v_source public.tasks;
  v_item jsonb;
  v_items jsonb := '[]'::jsonb;
  v_block text;
  v_id uuid;
  v_task public.tasks;
  v_rows jsonb := '[]'::jsonb;
  v_today date := (now() at time zone 'Asia/Seoul')::date;
begin
  select u.id::text as id, trim(coalesce(u.name::text, '')) as name, upper(trim(coalesce(u.role::text, ''))) as role, u.department::text as department, u.is_suspended
    into v_actor from public.app_users u where u.id::text = p_actor;
  if not found or coalesce(v_actor.is_suspended, false) or coalesce(v_actor.department, '') = '퇴사자' then
    return jsonb_build_object('error', '로그인이 만료되었습니다. 다시 로그인해 주세요.', 'code', 401);
  end if;
  v_admin := v_actor.role in ('ADMIN', 'SUPER_ADMIN', 'WORK_ADMIN');
  if jsonb_typeof(p -> 'taskIds') is distinct from 'array' or jsonb_array_length(p -> 'taskIds') not between 1 and 10 then
    return jsonb_build_object('error', '전달받을 업무를 확인해 주세요.', 'code', 400);
  end if;

  if p ->> 'sourceId' is not null then
    select * into v_source from public.tasks where id = (p ->> 'sourceId')::uuid;
    if not found then return jsonb_build_object('error', '업무를 찾을 수 없습니다. 새로고침 후 다시 시도해 주세요.', 'code', 404); end if;
    if not v_admin and (v_actor.name = '' or not (lower(trim(coalesce(v_source.created_by_name, ''))) = lower(v_actor.name) or exists (
      select 1 from unnest(coalesce(v_source.assigned_names, '{}') || coalesce(v_source.day_workers, '{}')
        || coalesce(v_source.evening_workers, '{}') || coalesce(v_source.night_workers, '{}')) n where lower(trim(n)) = lower(v_actor.name)))) then
      return jsonb_build_object('error', '배정된 직원만 비고를 전달할 수 있습니다.', 'code', 403);
    end if;
    if trim(coalesce(v_source.remarks, '')) = '' then return jsonb_build_object('error', '전달할 비고가 없습니다.', 'code', 400); end if;
    v_items := jsonb_build_array(jsonb_build_object('at', v_today, 'name', v_actor.name, 'hold', v_source.cargo_hold, 'title', v_source.title, 'content', trim(v_source.remarks)));
  else
    if not v_admin then return jsonb_build_object('error', '관리자만 처리할 수 있습니다.', 'code', 403); end if;
    -- 같은 비고를 여러 업무명으로 전달해 둔 경우 한 번만 넣습니다.
    select coalesce(jsonb_agg(to_jsonb(x) order by x.at), '[]'::jsonb) into v_items from (
      select distinct on (t.content, t.source_task_id) (t.created_at at time zone 'Asia/Seoul')::date as at, t.author_name as name, t.source_cargo_hold as hold, t.source_title as title, trim(t.content) as content
      from public.remark_transfers t where t.id::text in (select value from jsonb_array_elements_text(coalesce(p -> 'transferIds', '[]'::jsonb)))) x;
    if jsonb_array_length(v_items) = 0 then return jsonb_build_object('error', '이미 처리된 비고입니다. 목록을 다시 열어 주세요.', 'code', 409); end if;
  end if;

  for v_id in select distinct value::uuid from jsonb_array_elements_text(p -> 'taskIds') loop
    select * into v_task from public.tasks where id = v_id for update;
    if not found or v_task.task_type <> 'DAILY' or v_task.status = 'COMPLETED' or v_task.start_date < v_today or v_task.id is not distinct from v_source.id then
      raise exception using errcode = 'P0001', message = 'TARGET_NOT_AVAILABLE';
    end if;
    for v_item in select value from jsonb_array_elements(v_items) loop
      -- 같은 비고가 줄 단위로 그대로 들어 있으면 다시 넣지 않습니다.
      continue when position(chr(10) || (v_item ->> 'content') || chr(10) in chr(10) || coalesce(v_task.description, '') || chr(10)) > 0;
      v_block := '[전달 ' || to_char((v_item ->> 'at')::date, 'FMMM/FMDD') || ' ' || coalesce(nullif(v_item ->> 'name', ''), '작성자 미상')
        || case when coalesce(v_item ->> 'hold', '') || coalesce(v_item ->> 'title', '') = '' then ''
           else ' · ' || concat_ws(' ', nullif(v_item ->> 'hold', ''), nullif(v_item ->> 'title', '')) end || ']' || chr(10) || (v_item ->> 'content');
      update public.tasks set description = case when trim(coalesce(description, '')) = '' then v_block else rtrim(description) || chr(10) || chr(10) || v_block end
        where id = v_id returning * into v_task;
    end loop;
    v_rows := v_rows || (to_jsonb(v_task) - 'assigned_to' - 'assigned_name');
  end loop;

  if p ->> 'sourceId' is null then
    delete from public.remark_transfers t where t.id::text in (select value from jsonb_array_elements_text(p -> 'transferIds'));
  end if;
  return jsonb_build_object('rows', v_rows);
exception when raise_exception then
  if sqlerrm = 'TARGET_NOT_AVAILABLE' then
    return jsonb_build_object('error', '선택한 업무가 완료되었거나 삭제되었습니다. 업무를 다시 골라 주세요.', 'code', 409);
  end if;
  raise;
end $$;
revoke all on function public.task_forward_remark(text, jsonb) from public, anon, authenticated;
grant execute on function public.task_forward_remark(text, jsonb) to service_role;
