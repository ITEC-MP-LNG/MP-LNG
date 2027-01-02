-- 근무표: 병가·예비군 등은 쉬는 날로 보고, 날짜별 비고와 CABIN 업무 내용 수정을 저장합니다.
create or replace function public.schedule_is_off(p_code text)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_code in ('휴무', '턴', '연차', '대휴', '병가', '예비군', '민방위', '퇴사') or p_code like '%휴가', false)
$$;
revoke all on function public.schedule_is_off(text) from public, anon, authenticated;
grant execute on function public.schedule_is_off(text) to service_role;

alter table public.work_schedule_rows add column if not exists notes jsonb not null default '{}'::jsonb;

do $do$
declare
  v_def text := pg_get_functiondef('public.schedule_api(text,text,jsonb)'::regprocedure);
  v_pair text[];
begin
  if position('schedule_is_off' in v_def) > 0 then return; end if;
  foreach v_pair slice 1 in array array[
    -- 병가·예비군·휴가도 쉬는 날
    [$a$b.code in ('휴무', '턴', '연차', '대휴')$a$, $b$public.schedule_is_off(b.code)$b$],
    [$a$x.code in ('휴무', '턴', '연차', '대휴', '오전반차', '오후반차')$a$, $b$(public.schedule_is_off(x.code) or x.code in ('오전반차', '오후반차'))$b$],
    [$a$coalesce(d.value, '') not in ('휴무', '턴', '연차', '대휴')$a$, $b$not public.schedule_is_off(d.value)$b$],
    -- 비고 조회
    [$a$'team', r.team, 'days', r.days)$a$, $b$'team', r.team, 'days', r.days, 'notes', r.notes)$b$],
    [$a$'userId', r.user_id, 'days', r.days)$a$, $b$'userId', r.user_id, 'days', r.days, 'notes', r.notes)$b$],
    -- 다시 올려도 비고는 남깁니다. (파일에 메모가 있으면 메모가 우선)
    [$a$    delete from public.work_schedule_rows where month = v_month;
$a$, $b$    select coalesce(jsonb_agg(jsonb_build_object('userId', r.user_id, 'name', r.sheet_name, 'team', r.team, 'notes', r.notes)), '[]'::jsonb)
      into v_months from public.work_schedule_rows r where r.month = v_month and r.notes <> '{}'::jsonb;
    delete from public.work_schedule_rows where month = v_month;
$b$],
    [$a$(month, seq, team, sheet_name, user_id, days)$a$, $b$(month, seq, team, sheet_name, user_id, days, notes)$b$],
    [$a$v_item ->> 'userId', v_item -> 'days');$a$, $b$v_item ->> 'userId', v_item -> 'days',
          coalesce((select o.value -> 'notes' from jsonb_array_elements(v_months) o
            where o.value ->> 'userId' = v_item ->> 'userId'
              or ((o.value ->> 'userId' is null or v_item ->> 'userId' is null)
                and o.value ->> 'name' = left(trim(v_item ->> 'name'), 40) and o.value ->> 'team' = left(coalesce(v_item ->> 'team', ''), 40))
            order by (o.value ->> 'userId' = v_item ->> 'userId') desc nulls last limit 1), '{}'::jsonb)
          || case when jsonb_typeof(v_item -> 'notes') = 'object' then v_item -> 'notes' else '{}'::jsonb end);$b$],
    -- 비고 저장
    [$a$length(coalesce(d.value, '')) > 30) then
$a$, $b$length(coalesce(d.value, '')) > 30)
        or jsonb_typeof(coalesce(p -> 'notes', '{}'::jsonb)) <> 'object' or exists (
        select 1 from jsonb_each_text(coalesce(p -> 'notes', '{}'::jsonb)) d where d.key !~ '^([1-9]|[12]\d|3[01])$' or length(coalesce(d.value, '')) > 200) then
$b$],
    [$a$set days = jsonb_strip_nulls(days || (p -> 'days')) where$a$, $b$set days = jsonb_strip_nulls(days || (p -> 'days')),
        notes = jsonb_strip_nulls(notes || coalesce(p -> 'notes', '{}'::jsonb)) where$b$],
    -- CABIN 업무 내용 수정: 공정 스케줄 원본은 두고, 고친 날의 내용만 'fix'로 덧붙입니다.
    [$a$      or jsonb_array_length(p -> 'changes') not between 1 and 100 then
      return jsonb_build_object('error', '변경할 인원을 확인해 주세요.', 'code', 400);
    end if;
$a$, $b$      or jsonb_array_length(p -> 'changes') > 100 or jsonb_typeof(coalesce(p -> 'jobs', '[]'::jsonb)) <> 'array'
      or jsonb_array_length(p -> 'changes') + jsonb_array_length(coalesce(p -> 'jobs', '[]'::jsonb)) = 0 then
      return jsonb_build_object('error', '변경할 내용을 확인해 주세요.', 'code', 400);
    end if;
    for v_item in select value from jsonb_array_elements(coalesce(p -> 'jobs', '[]'::jsonb)) loop
      if coalesce(v_item ->> 'ship', '') !~ '^\d{4}$' or jsonb_typeof(v_item -> 'days') is distinct from 'object' or exists (
        select 1 from jsonb_each(v_item -> 'days') d where d.key !~ '^([1-9]|[12]\d|3[01])$'
          or case when jsonb_typeof(d.value) <> 'array' then true when jsonb_array_length(d.value) > 30 then true
            else exists (select 1 from jsonb_array_elements(d.value) j
              where length(coalesce(j.value ->> 'text', '')) not between 1 and 200 or length(coalesce(j.value ->> 'tank', '')) > 40) end) then
        return jsonb_build_object('error', '업무 내용을 확인해 주세요.', 'code', 400);
      end if;
    end loop;
$b$],
    [$a$    update public.work_schedules set updated_by = v_actor.id, updated_at = now() where month = v_month;
$a$, $b$    for v_item in select value from jsonb_array_elements(coalesce(p -> 'jobs', '[]'::jsonb)) loop
      update public.work_schedules s set chart =
        coalesce((select jsonb_agg(c.value order by c.ordinality) from jsonb_array_elements(s.chart) with ordinality c
          where not (c.value ? 'fix' and c.value -> 'ships' ->> 0 = v_item ->> 'ship')), '[]'::jsonb)
        || jsonb_build_array(jsonb_build_object('title', '앱에서 수정', 'ships', jsonb_build_array(v_item ->> 'ship'), 'tank', '', 'items', '[]'::jsonb,
          'fix', coalesce((select c.value -> 'fix' from jsonb_array_elements(s.chart) c
            where c.value ? 'fix' and c.value -> 'ships' ->> 0 = v_item ->> 'ship' limit 1), '{}'::jsonb) || (v_item -> 'days')))
        where s.month = v_month;
    end loop;
    update public.work_schedules set updated_by = v_actor.id, updated_at = now() where month = v_month;
$b$]
  ] loop
    if position(v_pair[1] in v_def) = 0 then raise exception '바꿀 부분을 찾지 못했습니다: %', v_pair[1]; end if;
    v_def := replace(v_def, v_pair[1], v_pair[2]);
  end loop;
  execute v_def;
end $do$;
