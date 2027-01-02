// 확인하지 않은 알람의 푸시를 보냅니다. DB(ship_monitor_dispatch)가 알람이 났을 때 바로, 그 뒤 1분마다 부릅니다.
// 누가 불러도 이미 정해진 사람에게 이미 때가 된 알림만 나가고, 50초 안에는 다시 나가지 않습니다(ship_monitor_claim).
import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/authSecurity';
import { sendPushToUsers } from '@/lib/push';
import { SHIP_MONITOR_ENABLED } from '@/lib/shipMonitor';

export const runtime = 'nodejs';
export const maxDuration = 30;

type Due = { user_id: string; monitor_id: string; ship_no: string | null; n: number; message: string; since: string; kind: string };

export async function POST(request: NextRequest) {
  if (!SHIP_MONITOR_ENABLED) return NextResponse.json({ error: '아직 사용하지 않는 기능입니다.' }, { status: 404 });
  try {
    const db = getSupabaseAdmin();
    const { data, error } = await db.rpc('ship_monitor_claim');
    if (error) throw error;

    // 내용이 같은 사람끼리 묶어 보냅니다.
    const groups = new Map<string, Due[]>();
    for (const due of (data || []) as Due[]) {
      const key = [due.monitor_id, due.ship_no, due.n, due.message].join('|');
      groups.set(key, [...(groups.get(key) || []), due]);
    }
    const origin = `https://${request.headers.get('x-forwarded-host') || request.headers.get('host')}`;
    const results = await Promise.allSettled([...groups.values()].map((dues) => {
      const { monitor_id, ship_no, n, message, since, kind } = dues[0];
      const time = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(since));
      const once = kind === 'stop' && n === 1;
      return sendPushToUsers(db, dues.map((due) => due.user_id), {
        title: `[${ship_no || '호선 미지정'} ${once ? '안내' : kind === 'offline' ? '연결 끊김' : '알람'}] ${time}${n > 1 ? `부터 ${n}건` : ''}`,
        body: `${message}${once ? '' : ' 앱에서 확인을 누를 때까지 1분마다 알립니다.'}`,
        url: `${origin}/ship-monitor?id=${monitor_id}`,
        tag: `ship-${monitor_id}-${Date.now()}`,
        group: `ship-${monitor_id}`,
      }, { urgency: 'high', ttl: once ? undefined : 120 }); // 1분마다 다시 보내므로 꺼져 있던 휴대폰에 밀린 알림이 쏟아지지 않게 합니다.
    }));
    const failed = results.filter((r) => r.status === 'rejected');
    if (failed.length) throw (failed[0] as PromiseRejectedResult).reason;
    return NextResponse.json({ sent: results.reduce((sum, r) => sum + (r.status === 'fulfilled' ? r.value.sent : 0), 0) });
  } catch (error) {
    console.error('[ship-monitor/notify] 실패:', (error as Error)?.message || error);
    return NextResponse.json({ error: '알람 발송에 실패했습니다.' }, { status: 500 });
  }
}
