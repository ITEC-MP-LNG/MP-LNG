-- 근무표: 연차·반차도 담당자 승인, 담당자 권한 부여(최초 담당자만 부여·해제 가능)
alter table public.work_schedule_managers add column if not exists is_owner boolean not null default false;
update public.work_schedule_managers set is_owner = true
  where not exists (select 1 from public.work_schedule_managers where is_owner);

-- schedule_api에서 달라지는 부분만 바꿉니다. 바꿀 곳을 찾지 못하면 전체를 취소합니다.
do $do$
declare
  v_def text := pg_get_functiondef('public.schedule_api(text,text,jsonb)'::regprocedure);
  v_pair text[];
begin
  foreach v_pair slice 1 in array array[
    ['case when v_kind = ''대휴'' then ''pending'' else ''approved'' end',
     'case when v_kind in (''휴무'', ''근무'') then ''approved'' else ''pending'' end'],
    ['-- 대휴는 신청만 되고, 근무표 담당자가 확인해야 확정됩니다.',
     '-- 연차·반차·대휴는 신청만 되고, 근무표 담당자가 승인해야 확정됩니다.'],
    ['and kind = ''대휴'' and status = ''pending''', 'and status = ''pending'''],
    ['jsonb_build_object(''userId'', l.user_id, ''date'', l.work_date,' || chr(10),
     'jsonb_build_object(''userId'', l.user_id, ''date'', l.work_date, ''kind'', l.kind,' || chr(10)],
    ['return jsonb_build_object(''months'', v_months, ''month'', v_month,' || chr(10),
     'return jsonb_build_object(''months'', v_months, ''month'', v_month,
      ''owner'', exists (select 1 from public.work_schedule_managers m where m.user_id = v_actor.id and m.is_owner),
      ''managers'', (select jsonb_agg(jsonb_build_object(''id'', m.user_id, ''owner'', m.is_owner,
          ''name'', (select u.name from public.app_users u where u.id::text = m.user_id)) order by m.is_owner desc, m.created_at)
        from public.work_schedule_managers m),' || chr(10)],
    ['  elsif p_action = ''decide'' then' || chr(10),
     '  elsif p_action = ''set-managers'' then
    if not exists (select 1 from public.work_schedule_managers m where m.user_id = v_actor.id and m.is_owner) then
      return jsonb_build_object(''error'', ''권한은 최초 담당자만 줄 수 있습니다.'', ''code'', 403);
    end if;
    if jsonb_typeof(p -> ''userIds'') is distinct from ''array'' or exists (
      select 1 from jsonb_array_elements_text(p -> ''userIds'') i where not exists (
        select 1 from public.app_users u where u.id::text = i.value and not coalesce(u.is_suspended, false)
          and upper(trim(coalesce(u.role::text, ''''))) in (''ADMIN'', ''SUPER_ADMIN''))) then
      return jsonb_build_object(''error'', ''관리자 계정에만 권한을 줄 수 있습니다.'', ''code'', 400);
    end if;
    delete from public.work_schedule_managers m where not m.is_owner
      and m.user_id not in (select i.value from jsonb_array_elements_text(p -> ''userIds'') i);
    insert into public.work_schedule_managers (user_id)
      select distinct i.value from jsonb_array_elements_text(p -> ''userIds'') i on conflict do nothing;
    return ''{}''::jsonb;

  elsif p_action = ''decide'' then' || chr(10)]
  ] loop
    if position(v_pair[1] in v_def) = 0 then raise exception '바꿀 부분을 찾지 못했습니다: %', v_pair[1]; end if;
    v_def := replace(v_def, v_pair[1], v_pair[2]);
  end loop;
  execute v_def;
end $do$;
