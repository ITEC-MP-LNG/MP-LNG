-- 업무(tasks)와 휴지통(task_trash)의 저장·삭제를 서버(/api/tasks)에서만 처리하기 위한 함수입니다.
-- 권한 확인과 저장을 한 번의 호출로 끝냅니다. 서버 키(service_role)만 실행할 수 있습니다.
grant select, insert, delete on public.task_trash to service_role;

create or replace function public.task_api(p_actor text, p_action text, p jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  c_cols constant text[] := array['title','description','start_date','end_date','time_slot','assigned_names','day_workers',
    'evening_workers','night_workers','shift_type','status','task_type','category','cargo_hold','remarks','remarks_edited_at',
    'completion_pending_review','completed_by_id','completed_by_name','completed_at','photo_paths',
    'require_all_assignees_consent','qr_scan_enabled','latitude','longitude','qr_scanned_at','qr_scanned_by'];
  v_actor record;
  v_admin boolean;
  v_me text;
  v_old public.tasks;
  v_new public.tasks;
  v_changes jsonb;
  v_item jsonb;
  v_cols text;
  v_bad text;
  v_rows jsonb := '[]'::jsonb;
  v_ids jsonb;
  v_weekly jsonb := '[]'::jsonb;
  v_assigned boolean;
  v_own_night boolean;
  v_today date := (now() at time zone 'Asia/Seoul')::date;
begin
  select u.id::text as id, u.name::text as name, upper(trim(coalesce(u.role::text, ''))) as role, u.department::text as department, u.is_suspended
    into v_actor from public.app_users u where u.id::text = p_actor;
  if not found or coalesce(v_actor.is_suspended, false) or coalesce(v_actor.department, '') = '퇴사자' then
    return jsonb_build_object('error', '로그인이 만료되었습니다. 다시 로그인해 주세요.', 'code', 401);
  end if;
  v_admin := v_actor.role in ('ADMIN', 'SUPER_ADMIN', 'WORK_ADMIN');
  v_me := lower(trim(coalesce(v_actor.name, '')));

  -- ── 직원 본인 업무 ──
  if p_action in ('my-status', 'my-remarks', 'my-night') then
    if p ->> 'id' is not null then
      select * into v_old from public.tasks where id = (p ->> 'id')::uuid for update;
      if not found then return jsonb_build_object('error', '업무를 찾을 수 없습니다. 새로고침 후 다시 시도해 주세요.', 'code', 404); end if;
      v_assigned := v_me <> '' and exists (
        select 1 from unnest(coalesce(v_old.assigned_names, '{}') || coalesce(v_old.day_workers, '{}')
          || coalesce(v_old.evening_workers, '{}') || coalesce(v_old.night_workers, '{}')) n where lower(trim(n)) = v_me);
      v_own_night := v_old.task_type = 'DAILY_OTHER' and case when coalesce(v_old.created_by_id, '') <> ''
        then v_old.created_by_id = v_actor.id else v_me <> '' and lower(trim(coalesce(v_old.created_by_name, ''))) = v_me end;
    end if;

    if p_action = 'my-status' then
      if v_old.id is null or coalesce(p ->> 'status', '') not in ('PENDING', 'IN_PROGRESS', 'COMPLETED') then
        return jsonb_build_object('error', '변경할 상태가 올바르지 않습니다.', 'code', 400);
      end if;
      if not (v_own_night or (v_old.task_type = 'DAILY' and v_assigned)) then
        return jsonb_build_object('error', '배정된 직원만 업무 상태를 변경할 수 있습니다.', 'code', 403);
      end if;
      if v_old.task_type = 'DAILY' and v_old.status = 'COMPLETED' and not v_old.completion_pending_review then
        return jsonb_build_object('error', '관리자 확인이 끝난 업무는 상태를 변경할 수 없습니다. 새로고침해 주세요.', 'code', 409);
      end if;
      update public.tasks t set
        status = p ->> 'status',
        remarks = coalesce(p ->> 'remarks', ''),
        completion_pending_review = case when v_old.task_type = 'DAILY' then p ->> 'status' = 'COMPLETED' else t.completion_pending_review end,
        completed_by_id = case when v_old.task_type = 'DAILY' and p ->> 'status' = 'COMPLETED' then null else t.completed_by_id end,
        completed_by_name = case when v_old.task_type = 'DAILY' and p ->> 'status' = 'COMPLETED' then null else t.completed_by_name end,
        completed_at = case when v_old.task_type = 'DAILY' and p ->> 'status' = 'COMPLETED' then null else t.completed_at end
      where t.id = v_old.id returning * into v_new;
      p := p || '{"weekly": true}'::jsonb;

    elsif p_action = 'my-remarks' then
      if v_old.id is null or not (v_own_night or (v_old.task_type = 'DAILY' and v_assigned)) then
        return jsonb_build_object('error', '본인 업무만 비고를 수정할 수 있습니다.', 'code', 403);
      end if;
      if v_old.status <> 'COMPLETED' or v_old.start_date < v_today - 3 or v_old.start_date > v_today then
        return jsonb_build_object('error', '최근 3일 이내의 완료된 본인 업무만 비고를 수정할 수 있습니다.', 'code', 409);
      end if;
      update public.tasks set remarks = coalesce(p ->> 'remarks', ''), remarks_edited_at = now() where id = v_old.id returning * into v_new;

    else
      if trim(coalesce(p ->> 'title', '')) = '' or coalesce(p ->> 'date', '') !~ '^\d{4}-\d{2}-\d{2}$' or v_me = '' then
        return jsonb_build_object('error', '업무명과 업무일을 확인해 주세요.', 'code', 400);
      end if;
      if v_old.id is null then
        insert into public.tasks (title, description, start_date, end_date, time_slot, task_type, assigned_names, day_workers, night_workers, status, created_by_id, created_by_name)
        values (trim(p ->> 'title'), trim(coalesce(p ->> 'description', '')), (p ->> 'date')::date, (p ->> 'date')::date, '야간', 'DAILY_OTHER',
          array[v_actor.name], null, null, 'PENDING', v_actor.id, v_actor.name) returning * into v_new;
      else
        if not v_own_night then return jsonb_build_object('error', '작성자 본인의 야간업무만 수정할 수 있습니다.', 'code', 403); end if;
        update public.tasks set title = trim(p ->> 'title'), description = trim(coalesce(p ->> 'description', '')),
          start_date = (p ->> 'date')::date, end_date = (p ->> 'date')::date, time_slot = '야간', assigned_names = array[v_actor.name],
          day_workers = null, night_workers = null, category = null, cargo_hold = null
        where id = v_old.id returning * into v_new;
      end if;
    end if;

  -- ── 아래는 관리자만 ──
  elsif not v_admin then
    return jsonb_build_object('error', '관리자만 처리할 수 있습니다.', 'code', 403);

  elsif p_action = 'update' then
    v_changes := coalesce(p -> 'changes', '{}'::jsonb);
    select string_agg(k, ', ') into v_bad from jsonb_object_keys(v_changes) k where k <> all (c_cols);
    if v_bad is not null or v_changes = '{}'::jsonb then
      return jsonb_build_object('error', '변경할 수 없는 항목이 포함되어 있습니다.', 'code', 400);
    end if;
    select * into v_old from public.tasks where id = (p ->> 'id')::uuid for update;
    -- 조건에 맞지 않으면(다른 사람이 먼저 변경 등) 저장하지 않고 빈 결과를 돌려줍니다.
    if not found
      or (p ->> 'ifStatus' is not null and v_old.status is distinct from p ->> 'ifStatus')
      or (coalesce((p ->> 'ifPendingReview')::boolean, false) and not v_old.completion_pending_review) then
      return jsonb_build_object('rows', '[]'::jsonb, 'weeklyIds', '[]'::jsonb);
    end if;
    -- 확인자와 확인 시각은 화면 값 대신 로그인한 관리자와 서버 시각을 씁니다.
    if v_changes ->> 'completed_at' is not null then
      v_changes := v_changes || jsonb_build_object('completed_at', now(), 'completed_by_id', v_actor.id, 'completed_by_name', v_actor.name);
    end if;
    if v_changes ->> 'remarks_edited_at' is not null then v_changes := v_changes || jsonb_build_object('remarks_edited_at', now()); end if;
    select string_agg(format('%I', k), ', ') into v_cols from jsonb_object_keys(v_changes) k;
    execute format('update public.tasks set (%s) = (select %s from jsonb_populate_record(null::public.tasks, $1)) where id = $2 returning *', v_cols, v_cols)
      into v_new using v_changes, v_old.id;

  elsif p_action = 'insert' then
    if jsonb_typeof(p -> 'rows') is distinct from 'array' or jsonb_array_length(p -> 'rows') not between 1 and 200 then
      return jsonb_build_object('error', '등록할 업무를 확인해 주세요.', 'code', 400);
    end if;
    for v_item in select value from jsonb_array_elements(p -> 'rows') loop
      if v_item ? 'created_by_id' then
        v_item := v_item || jsonb_build_object('created_by_id', v_actor.id, 'created_by_name', v_actor.name);
      end if;
      select string_agg(k, ', ') into v_bad from jsonb_object_keys(v_item) k where k <> all (c_cols || array['created_by_id', 'created_by_name']);
      if v_bad is not null then return jsonb_build_object('error', '등록할 수 없는 항목이 포함되어 있습니다.', 'code', 400); end if;
      select string_agg(format('%I', k), ', ') into v_cols from jsonb_object_keys(v_item) k;
      execute format('insert into public.tasks (%s) select %s from jsonb_populate_record(null::public.tasks, $1) returning *', v_cols, v_cols)
        into v_new using v_item;
      v_rows := v_rows || (to_jsonb(v_new) - 'assigned_to' - 'assigned_name');
    end loop;
    return jsonb_build_object('rows', v_rows);

  elsif p_action = 'exclude-workers' then
    -- 휴무자 자동 제외: 여러 업무를 한 번에 저장합니다.
    with src as (
      select (i ->> 'id')::uuid as id, array(select jsonb_array_elements_text(i -> 'assigned_names')) as names
      from jsonb_array_elements(p -> 'items') i
    ), done as (
      update public.tasks t set assigned_names = src.names from src
      where t.id = src.id and t.status <> 'COMPLETED' returning t.id
    ) select coalesce(jsonb_agg(id), '[]'::jsonb) into v_ids from done;
    return jsonb_build_object('ids', v_ids);

  elsif p_action = 'delete' then
    -- 휴지통 보관과 삭제를 함께 처리합니다. 보관에 실패하면 삭제도 되지 않습니다.
    if jsonb_typeof(p -> 'ids') is distinct from 'array' or jsonb_array_length(p -> 'ids') not between 1 and 1000 then
      return jsonb_build_object('error', '삭제할 업무를 확인해 주세요.', 'code', 400);
    end if;
    with gone as (
      delete from public.tasks t where t.id in (select value::uuid from jsonb_array_elements_text(p -> 'ids')) returning t.*
    ), kept as (
      insert into public.task_trash (original_id, task_title, task_date, category, cargo_hold, deleted_by_name, payload)
      select g.id::text, g.title, g.start_date::text, g.category, g.cargo_hold, v_actor.name, to_jsonb(g) from gone g returning original_id
    ) select coalesce(jsonb_agg(original_id), '[]'::jsonb) into v_ids from kept;
    return jsonb_build_object('ids', v_ids);

  elsif p_action = 'delete-weekly-month' then
    if coalesce(p ->> 'month', '') !~ '^\d{4}-(0[1-9]|1[0-2])$' then
      return jsonb_build_object('error', '삭제할 월을 확인해 주세요.', 'code', 400);
    end if;
    with gone as (
      delete from public.tasks where task_type = 'WEEKLY' and start_date >= ((p ->> 'month') || '-01')::date
        and start_date < (((p ->> 'month') || '-01')::date + interval '1 month') returning id
    ) select coalesce(jsonb_agg(id), '[]'::jsonb) into v_ids from gone;
    return jsonb_build_object('ids', v_ids);

  elsif p_action = 'trash-list' then
    delete from public.task_trash where deleted_at < now() - interval '14 days';
    select coalesce(jsonb_agg(to_jsonb(x) order by x.deleted_at desc), '[]'::jsonb) into v_rows from (
      select id, original_id, task_title, task_date, category, cargo_hold, deleted_by_name, deleted_at, payload
      from public.task_trash order by deleted_at desc limit 100) x;
    return jsonb_build_object('rows', v_rows);

  elsif p_action = 'trash-restore' then
    select payload into v_item from public.task_trash where id = (p ->> 'id')::uuid;
    if not found then return jsonb_build_object('error', '휴지통에서 찾을 수 없습니다. 다시 열어 주세요.', 'code', 404); end if;
    if exists (select 1 from public.tasks where id = (v_item ->> 'id')::uuid) then
      return jsonb_build_object('error', '같은 업무가 이미 있어 복원할 수 없습니다.', 'code', 409);
    end if;
    select string_agg(format('%I', k), ', ') into v_cols from jsonb_object_keys(v_item) k
      where k in (select a.attname::text from pg_catalog.pg_attribute a where a.attrelid = 'public.tasks'::regclass and a.attnum > 0 and not a.attisdropped);
    execute format('insert into public.tasks (%s) select %s from jsonb_populate_record(null::public.tasks, $1) returning *', v_cols, v_cols)
      into v_new using v_item;
    delete from public.task_trash where id = (p ->> 'id')::uuid;

  elsif p_action = 'trash-purge' then
    delete from public.task_trash where id = (p ->> 'id')::uuid;
    return jsonb_build_object('rows', '[]'::jsonb);

  else
    return jsonb_build_object('error', '지원하지 않는 요청입니다.', 'code', 400);
  end if;

  -- 주간 불러오기로 만든 일일업무면 일자·업무명·호선·화물창이 같은 주간업무 상태도 함께 맞춥니다.
  if coalesce((p ->> 'weekly')::boolean, false) and v_old.task_type = 'DAILY' and trim(v_old.title) <> '' then
    with done as (
      update public.tasks t set status = v_new.status,
        completed_by_id = case when v_new.completed_at is not null then v_new.completed_by_id else t.completed_by_id end,
        completed_by_name = case when v_new.completed_at is not null then v_new.completed_by_name else t.completed_by_name end,
        completed_at = coalesce(v_new.completed_at, t.completed_at)
      where t.task_type = 'WEEKLY' and t.start_date = v_old.start_date and t.title = trim(v_old.title)
        and coalesce(t.category, '') = coalesce(v_old.category, '') and coalesce(t.cargo_hold, '') = coalesce(v_old.cargo_hold, '')
      returning t.id
    ) select coalesce(jsonb_agg(id), '[]'::jsonb) into v_weekly from done;
  end if;
  return jsonb_build_object('rows', jsonb_build_array(to_jsonb(v_new) - 'assigned_to' - 'assigned_name'), 'weeklyIds', v_weekly);
end $$;

revoke execute on function public.task_api(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.task_api(text, text, jsonb) to service_role;
