// 차량을 사용 시작한 뒤 일정 시간이 지나도 "주차 완료"가 안 된 기록을 찾아 운전자에게 알립니다.
// GitHub Actions(.github/workflows/vehicle-parking-check.yml)가 30분마다 이 주소를 호출합니다.
// 같은 사용 기록은 한 번만 알립니다(push_event_log). 주차 완료하면 다음 점검부터 대상에서 빠집니다.
import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/authSecurity';
import { findActiveAdmins, findActiveUsersByIds, sendPushToUsers } from '@/lib/push';

export const runtime = 'nodejs';
export const maxDuration = 60;

// 사용 시작 후 몇 분이 지나면 알릴지 (기본 120분)
const ALERT_MINUTES = Math.max(10, Number(process.env.VEHICLE_PARKING_ALERT_MINUTES) || 120);
// 1로 두면 관리자에게도 같은 내용을 보냅니다 (기본: 운전자만)
const ALSO_ADMINS = process.env.VEHICLE_PARKING_ALERT_ADMINS === '1';
// 너무 오래된 미주차 기록(1일 초과)은 매번 다시 보지 않습니다.
const LOOKBACK_HOURS = 12;

type UsageRow = {
  id: string;
  vehicle_number: string;
  user_id: string | null;
  user_name: string | null;
  used_at: string;
};

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: 'CRON_SECRET 설정이 필요합니다.' }, { status: 500 });
  if (req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: '인증되지 않은 요청입니다.' }, { status: 401 });
  }

  try {
    const supabase = getSupabaseAdmin();
    const now = Date.now();
    const cutoff = new Date(now - ALERT_MINUTES * 60_000).toISOString();
    const oldest = new Date(now - LOOKBACK_HOURS * 3_600_000).toISOString();

    const { data, error } = await supabase
      .from('work_vehicle_usage')
      .select('id, vehicle_number, user_id, user_name, used_at')
      .eq('is_parked', false)
      .lte('used_at', cutoff)
      .gte('used_at', oldest)
      .order('used_at', { ascending: true })
      .limit(200);
    if (error) throw error;
    const rows = (data || []) as UsageRow[];
    if (!rows.length) return NextResponse.json({ checked: 0, alerted: 0 });

    const drivers = await findActiveUsersByIds(
      supabase,
      [...new Set(rows.map((r) => String(r.user_id || '')).filter(Boolean))]
    );
    const driverIds = new Set(drivers.map((d) => d.id));
    const admins = ALSO_ADMINS ? await findActiveAdmins(supabase) : [];

    let alerted = 0;
    for (const r of rows) {
      const usedAt = new Date(r.used_at);
      const minutes = Math.floor((now - usedAt.getTime()) / 60_000);
      const elapsed = minutes >= 60 ? `${Math.floor(minutes / 60)}시간 ${minutes % 60}분` : `${minutes}분`;
      const startText = new Intl.DateTimeFormat('ko-KR', {
        timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false,
      }).format(usedAt);
      const eventKey = `vehicle-parking:${r.id}`;
      const tag = `vehicle-parking-${r.id}`;

      if (r.user_id && driverIds.has(String(r.user_id))) {
        const res = await sendPushToUsers(supabase, [String(r.user_id)], {
          title: `[주차 등록 필요] ${r.vehicle_number}`,
          body: `${startText}에 사용 시작한 차량이 ${elapsed} 지나도록 주차 등록되지 않았습니다. 주차 후 앱에서 주차 완료를 눌러 주세요.`,
          tag,
        }, { eventKey, eventType: 'VEHICLE_PARKING' });
        alerted += res.sent;
      }

      if (admins.length) {
        const res = await sendPushToUsers(supabase, admins.map((a) => a.id).filter((id) => id !== String(r.user_id || '')), {
          title: `[미주차 차량] ${r.vehicle_number}`,
          body: `${r.user_name || '사용자'} · ${startText} 사용 시작 후 ${elapsed} 경과, 주차 미등록`,
          tag,
        }, { eventKey: `${eventKey}:admin`, eventType: 'VEHICLE_PARKING' });
        alerted += res.sent;
      }
    }

    return NextResponse.json({ checked: rows.length, alerted, alertMinutes: ALERT_MINUTES });
  } catch (err) {
    console.error('[vehicle-parking-check] 실패:', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: '미주차 점검 중 오류가 발생했습니다.' }, { status: 500 });
  }
}
