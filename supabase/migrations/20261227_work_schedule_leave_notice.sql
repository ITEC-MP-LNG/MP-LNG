-- 근무표: 연차·반차는 승인 없이 바로 등록(정식 결재는 회사 ERP), 대휴만 권한자 승인
-- 권한자가 알 수 있도록 등록·취소 내역을 남기고, 서버가 알림을 보낼 대상을 돌려줍니다.
create table if not exists public.work_schedule_leave_log (
  id bigint generated always as identity primary key,
  user_id text not null,
  work_date date not null,
  kind text not null,
  action text not null check (action in ('add', 'cancel')),
  created_at timestamptz not null default now()
);
create index if not exists work_schedule_leave_log_at_idx on public.work_schedule_leave_log (created_at);
create table if not exists public.work_schedule_settings (key text primary key, value text not null);
alter table public.work_schedule_leave_log enable row level security;
alter table public.work_schedule_settings enable row level security;
revoke all on public.work_schedule_leave_log, public.work_schedule_settings from anon, authenticated;

do $do$
declare
  v_def text := pg_get_functiondef('public.schedule_api(text,text,jsonb)'::regprocedure);
  v_pair text[];
begin
  foreach v_pair slice 1 in array array[
    ['  v_months jsonb;', '  v_months jsonb;' || chr(10) || '  v_old text;' || chr(10) || '  v_notify jsonb;'],
    ['case when v_kind in (''휴무'', ''근무'') then ''approved'' else ''pending'' end', 'case when v_kind = ''대휴'' then ''pending'' else ''approved'' end'],
    ['-- 연차·반차·대휴는 신청만 되고, 근무표 담당자가 승인해야 확정됩니다.', '-- 연차·반차는 바로 등록되고, 대휴는 권한자가 승인해야 확정됩니다.'],
    ['    if v_kind is null then' || chr(10),
     '    -- 본인이 휴가를 등록·변경·취소하면 내역을 남기고 권한자에게 알립니다.
    select l.kind into v_old from public.work_schedule_leaves l where l.user_id = v_target and l.work_date = v_date and l.status <> ''rejected'';
    if v_target = v_actor.id and v_kind is distinct from v_old
      and (v_kind in (''연차'', ''오전반차'', ''오후반차'', ''대휴'') or v_old in (''연차'', ''오전반차'', ''오후반차'', ''대휴'')) then
      insert into public.work_schedule_leave_log (user_id, work_date, kind, action)
        values (v_target, v_date, case when v_kind in (''연차'', ''오전반차'', ''오후반차'', ''대휴'') then v_kind else v_old end,
          case when v_kind in (''연차'', ''오전반차'', ''오후반차'', ''대휴'') then ''add'' else ''cancel'' end)
        returning jsonb_build_object(''name'', v_actor.name, ''date'', work_date, ''kind'', kind, ''action'', action,
          ''ids'', (select coalesce(jsonb_agg(m.user_id), ''[]''::jsonb) from public.work_schedule_managers m where m.user_id <> v_actor.id)) into v_notify;
      delete from public.work_schedule_leave_log g where g.created_at < now() - interval ''90 days'';
    end if;
    if v_kind is null then' || chr(10)],
    ['return jsonb_build_object(''leave'', null);', 'return jsonb_build_object(''leave'', null, ''notify'', v_notify);'],
    ['return jsonb_build_object(''leave'', jsonb_build_object(''date''', 'return jsonb_build_object(''notify'', v_notify, ''leave'', jsonb_build_object(''date'''],
    ['      ''pending'', coalesce(',
     '      ''history'', coalesce((select jsonb_agg(to_jsonb(x) order by x.at desc) from (
          select g.id, g.work_date as date, g.kind, g.action, g.created_at as at, (select u.name from public.app_users u where u.id::text = g.user_id) as name
          from public.work_schedule_leave_log g where v_manager and g.created_at > now() - interval ''14 days'' order by g.created_at desc limit 50) x), ''[]''::jsonb),
      ''pending'', coalesce('],
    ['        ''holidays'', coalesce(', '        ''erpUrl'', (select c.value from public.work_schedule_settings c where c.key = ''erp_url''),' || chr(10) || '        ''holidays'', coalesce(']
  ] loop
    if position(v_pair[1] in v_def) = 0 then raise exception '바꿀 부분을 찾지 못했습니다: %', v_pair[1]; end if;
    v_def := replace(v_def, v_pair[1], v_pair[2]);
  end loop;
  execute v_def;
end $do$;
