// 배 모니터링 조회와 확인. 관리자는 모든 호선, 나머지는 PC에서 볼 사람으로 고른 호선만 봅니다.
import { NextRequest, NextResponse } from 'next/server';
import { monitorUser } from '@/lib/shipMonitorServer';
import type { Monitor, MonitorAlarm, MonitorData, MonitorResponse } from '@/lib/shipMonitor';

export const runtime = 'nodejs';

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

type Row = { id: string; ship_no: string; running: boolean; data: MonitorData | null; last_seen_at: string | null };
type AlarmRow = Omit<MonitorAlarm, 'acks' | 'mine'> & { recipients: string[]; acks: Record<string, { name: string; at: string }> };

export async function GET(request: NextRequest) {
  try {
    const user = await monitorUser(request);
    if (!user) return json({ error: '로그인이 필요합니다.' }, 401);
    const { db } = user;
    const [monitors, viewers, subs] = await Promise.all([
      db.from('ship_monitors').select('id, ship_no, running, data, last_seen_at').is('revoked_at', null).not('ship_no', 'is', null).order('ship_no'),
      db.from('ship_monitor_viewers').select('monitor_id, user_id'),
      db.from('push_subscriptions').select('endpoint').eq('user_id', user.id),
    ]);
    const failed = monitors.error || viewers.error || subs.error;
    if (failed) throw failed;

    const visible = (monitors.data as Row[]).filter((m) => user.isAdmin || viewers.data!.some((v) => v.monitor_id === m.id && v.user_id === user.id));
    const ids = [...new Set(viewers.data!.filter((v) => visible.some((m) => m.id === v.monitor_id)).map((v) => String(v.user_id)))];
    const [people, pushed, alarms] = await Promise.all([
      db.from('app_users').select('id, name').in('id', ids),
      db.from('push_subscriptions').select('user_id').in('user_id', ids),
      Promise.all(visible.map((m) => db.from('ship_monitor_alarms')
        .select('id, kind, message, started_at, ended_at, pc_acked_at, recipients, acks')
        .eq('monitor_id', m.id).order('created_at', { ascending: false }).limit(30))),
    ]);
    const broken = people.error || pushed.error || alarms.find((a) => a.error)?.error;
    if (broken) throw broken;

    const names = new Map(people.data!.map((p) => [String(p.id), String(p.name || '')]));
    const withPush = new Set(pushed.data!.map((p) => String(p.user_id)));
    const body: MonitorResponse = {
      isAdmin: user.isAdmin,
      userId: user.id,
      endpoints: subs.data!.map((s) => s.endpoint),
      monitors: visible.map((m, i): Monitor => {
        const watching = viewers.data!.filter((v) => v.monitor_id === m.id).map((v) => String(v.user_id));
        return {
          id: m.id, ship_no: m.ship_no, running: m.running, data: m.data,
          age: m.last_seen_at ? Math.max(0, Math.round((Date.now() - Date.parse(m.last_seen_at)) / 1000)) : null,
          viewers: watching.map((id) => ({ id, name: names.get(id) || id, push: withPush.has(id) })),
          alarms: (alarms[i].data as AlarmRow[]).map(({ recipients, acks, ...a }) => ({
            ...a,
            acks: Object.values(acks),
            mine: watching.includes(user.id) && recipients.includes(user.id) && !acks[user.id] && (a.kind === 'pc' || (a.kind === 'offline' && !a.ended_at)),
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
      const { data: viewer, error: viewerError } = await db.from('ship_monitor_viewers').select('user_id').eq('monitor_id', monitorId).eq('user_id', user.id).maybeSingle();
      if (viewerError) throw viewerError;
      if (!viewer) return json({ error: '이 호선의 알람을 받는 사람이 아닙니다.' }, 403);
      const { error } = await db.rpc('ship_monitor_ack', { p_monitor: monitorId, p_user: user.id, p_name: user.name, p_ids: ids });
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
