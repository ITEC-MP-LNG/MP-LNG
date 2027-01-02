// 배 모니터링 조회와 확인. 관리자는 모든 호선, 나머지는 근무표에서 지금 근무 중인 호선만 봅니다. (DB의 ship_monitor_people)
import { NextRequest, NextResponse } from 'next/server';
import { monitorUser } from '@/lib/shipMonitorServer';
import { SHIP_MONITOR_ENABLED, type Monitor, type MonitorAlarm, type MonitorData, type MonitorResponse } from '@/lib/shipMonitor';

export const runtime = 'nodejs';

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

type Row = { id: string; ship_no: string; running: boolean; data: MonitorData | null; last_seen_at: string | null };
type Person = { monitor_id: string; user_id: string; name: string; crew: boolean };
type AlarmRow = Omit<MonitorAlarm, 'acks' | 'mine'> & { recipients: string[]; acks: Record<string, { name: string; at: string }> };

export async function GET(request: NextRequest) {
  if (!SHIP_MONITOR_ENABLED) return NextResponse.json({ error: '아직 사용하지 않는 기능입니다.' }, { status: 404 });
  try {
    const user = await monitorUser(request);
    if (!user) return json({ error: '로그인이 필요합니다.' }, 401);
    const { db } = user;
    // 메뉴를 보여 줄지만 확인합니다.
    if (request.nextUrl.searchParams.has('menu')) {
      if (user.isAdmin) return json({ show: true });
      const { data, error } = await db.rpc('ship_monitor_people');
      if (error) throw error;
      return json({ show: (data as Person[]).some((p) => p.user_id === user.id) });
    }
    const [monitors, open, staff, on, subs] = await Promise.all([
      db.from('ship_monitors').select('id, ship_no, running, data, last_seen_at').is('revoked_at', null).not('ship_no', 'is', null).order('ship_no'),
      db.rpc('ship_monitor_open'),
      db.rpc('ship_monitor_people'),
      db.from('ship_monitor_admins').select('ship_no').eq('user_id', user.id),
      db.from('push_subscriptions').select('endpoint').eq('user_id', user.id),
    ]);
    const failed = monitors.error || open.error || staff.error || on.error || subs.error;
    if (failed) throw failed;

    const people = staff.data as Person[];
    // 전 공정이 완료된 호선은 아무에게도 보이지 않습니다.
    const openIds = new Set((open.data as { monitor_id: string }[]).map((o) => o.monitor_id));
    const visible = (monitors.data as Row[]).filter((m) => openIds.has(m.id)).filter((m) => user.isAdmin || people.some((p) => p.monitor_id === m.id && p.user_id === user.id));
    const ids = [...new Set(people.filter((p) => visible.some((m) => m.id === p.monitor_id)).map((p) => p.user_id))];
    const [pushed, alarms] = await Promise.all([
      db.from('push_subscriptions').select('user_id').in('user_id', ids),
      Promise.all(visible.map((m) => db.from('ship_monitor_alarms')
        .select('id, kind, message, started_at, ended_at, pc_acked_at, recipients, acks')
        .eq('monitor_id', m.id).eq('ship_no', m.ship_no).order('created_at', { ascending: false }).limit(30))),
    ]);
    const broken = pushed.error || alarms.find((a) => a.error)?.error;
    if (broken) throw broken;

    const withPush = new Set(pushed.data!.map((p) => String(p.user_id)));
    const body: MonitorResponse = {
      isAdmin: user.isAdmin,
      userId: user.id,
      endpoints: subs.data!.map((s) => s.endpoint),
      monitors: visible.map((m, i): Monitor => {
        const watching = people.filter((p) => p.monitor_id === m.id);
        const mine = watching.some((p) => p.user_id === user.id);
        return {
          id: m.id, ship_no: m.ship_no, running: m.running, data: m.data,
          age: m.last_seen_at ? Math.max(0, Math.round((Date.now() - Date.parse(m.last_seen_at)) / 1000)) : null,
          viewers: watching.map((p) => ({ id: p.user_id, name: p.name || p.user_id, crew: p.crew, push: withPush.has(p.user_id) })),
          alarmOn: user.isAdmin && on.data!.some((o) => o.ship_no === m.ship_no),
          alarms: (alarms[i].data as AlarmRow[]).map(({ recipients, acks, ...a }) => ({
            ...a,
            acks: Object.values(acks),
            mine: mine && recipients.includes(user.id) && !acks[user.id] && (a.kind === 'pc' || (a.kind === 'offline' && !a.ended_at)),
          })),
        };
      }),
    };
    return json(body);
  } catch (error) {
    console.error('[ship-monitor GET]', (error as Error)?.message || error);
    return json({ error: '값을 불러오지 못했습니다.' }, 500);
  }
}

export async function POST(request: NextRequest) {
  if (!SHIP_MONITOR_ENABLED) return NextResponse.json({ error: '아직 사용하지 않는 기능입니다.' }, { status: 404 });
  try {
    const user = await monitorUser(request);
    if (!user) return json({ error: '로그인이 필요합니다.' }, 401);
    const { db } = user;
    const body = await request.json().catch(() => null);
    const monitorId = String(body?.monitorId || '');
    if (!/^[0-9a-f-]{36}$/i.test(monitorId)) return json({ error: '잘못된 요청입니다.' }, 400);

    if (body.action === 'ack') {
      // 화면에 보인 알람만 확인합니다. 그사이 새로 난 알람은 계속 알립니다.
      const ids = Array.isArray(body.ids) ? body.ids.map(String).filter((id: string) => /^[0-9a-f-]{36}$/i.test(id)).slice(0, 100) : [];
      const { data: people, error: peopleError } = await db.rpc('ship_monitor_people');
      if (peopleError) throw peopleError;
      if (!(people as Person[]).some((p) => p.monitor_id === monitorId && p.user_id === user.id)) return json({ error: '지금 이 호선의 알람을 받는 사람이 아닙니다.' }, 403);
      const { error } = await db.rpc('ship_monitor_ack', { p_monitor: monitorId, p_user: user.id, p_name: user.name, p_ids: ids });
      if (error) throw error;
      return json({ success: true });
    }
    if (body.action === 'alarm') {
      // 관리자가 이 호선의 자기 알람을 켜고 끕니다. PC를 다시 연결해도 남도록 호선 번호로 저장합니다.
      if (!user.isAdmin) return json({ error: '관리자만 바꿀 수 있습니다. 근무자의 알람은 근무표를 따릅니다.' }, 403);
      if (typeof body.on !== 'boolean') return json({ error: '잘못된 요청입니다.' }, 400);
      const { data: monitor, error: monitorError } = await db.from('ship_monitors').select('ship_no').eq('id', monitorId).is('revoked_at', null).maybeSingle();
      if (monitorError) throw monitorError;
      if (!monitor?.ship_no) return json({ error: '연결이 끊긴 배입니다.' }, 404);
      const row = { ship_no: monitor.ship_no, user_id: user.id };
      const { error } = body.on ? await db.from('ship_monitor_admins').upsert(row) : await db.from('ship_monitor_admins').delete().match(row);
      if (error) throw error;
      return json({ success: true });
    }
    if (body.action === 'disconnect') {
      if (!user.isAdmin) return json({ error: '관리자만 PC 연결을 끊을 수 있습니다.' }, 403);
      const { error } = await db.from('ship_monitors').update({ revoked_at: new Date().toISOString(), running: false }).eq('id', monitorId);
      if (error) throw error;
      return json({ success: true });
    }
    return json({ error: '지원하지 않는 요청입니다.' }, 400);
  } catch (error) {
    console.error('[ship-monitor POST]', (error as Error)?.message || error);
    return json({ error: '처리하지 못했습니다. 다시 눌러 주세요.' }, 500);
  }
}
