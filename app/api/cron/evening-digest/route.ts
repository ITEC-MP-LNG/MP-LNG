// 저녁 묶음 알림: 낮 동안 쌓인 "내일 이후 업무·교육 변경"을 사람별로 한 통에 모아 보냅니다.
// Vercel Schedules(vercel.json의 schedules.evening-digest, 한국 17:00)가 호출합니다.
// Hobby 플랜은 지연 범위가 항상 15분이라 17:00~17:15 사이에 실행됩니다.
// Vercel이 CRON_SECRET 환경변수를 Authorization 헤더로 자동으로 붙여 보냅니다.
import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/authSecurity';
import { type ChangeKind, findActiveUsersByIds, koreaToday, sendPushToUsers } from '@/lib/push';

export const runtime = 'nodejs';
export const maxDuration = 60;

type PendingRow = {
  id: number;
  user_id: string;
  ref_kind: 'TASK' | 'EDUCATION';
  change: ChangeKind;
  title: string;
  ref_date: string | null;
  time_slot: string | null;
};

const LABEL: Record<'TASK' | 'EDUCATION', Record<ChangeKind, string>> = {
  TASK: { added: '업무 배정', changed: '업무 변경', removed: '업무 제외', deleted: '업무 취소' },
  EDUCATION: { added: '교육 안내', changed: '교육 변경', removed: '교육 제외', deleted: '교육 취소' },
};

const MAX_LINES = 4;

function lineOf(r: PendingRow) {
  const when = [r.ref_date ? r.ref_date.slice(5, 10).replace('-', '/') : '', r.time_slot || ''].filter(Boolean).join(' ');
  return `• ${when} ${LABEL[r.ref_kind][r.change]}: ${r.title}`.replace(/\s+/g, ' ');
}

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: 'CRON_SECRET 설정이 필요합니다.' }, { status: 500 });
  if (req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: '인증되지 않은 요청입니다.' }, { status: 401 });
  }

  try {
    const supabase = getSupabaseAdmin();
    const today = koreaToday();

    const { data, error } = await supabase
      .from('push_pending_changes')
      .select('id, user_id, ref_kind, change, title, ref_date, time_slot')
      .is('sent_at', null)
      .order('ref_date', { ascending: true })
      .order('time_slot', { ascending: true })
      .limit(2000);
    if (error) throw error;

    const rows = (data || []) as PendingRow[];
    if (rows.length === 0) return NextResponse.json({ users: 0, rows: 0 });

    // 이미 지난 일정(발송이 하루 이상 밀린 경우)은 보내지 않고 정리만 합니다.
    const fresh = rows.filter((r) => !r.ref_date || r.ref_date >= today);
    const byUser = new Map<string, PendingRow[]>();
    for (const r of fresh) {
      const list = byUser.get(String(r.user_id)) || [];
      list.push(r);
      byUser.set(String(r.user_id), list);
    }

    const activeIds = new Set((await findActiveUsersByIds(supabase, [...byUser.keys()])).map((u) => u.id));
    let sent = 0;

    for (const [userId, list] of byUser) {
      if (!activeIds.has(userId)) continue;
      const lines = list.slice(0, MAX_LINES).map(lineOf);
      if (list.length > MAX_LINES) lines.push(`외 ${list.length - MAX_LINES}건`);
      const res = await sendPushToUsers(
        supabase,
        [userId],
        {
          title: `[내일 이후 일정] 변경 ${list.length}건`,
          body: `${lines.join('\n')}\n앱에서 확인하세요.`,
          tag: `evening-digest-${today}`,
        },
        { eventKey: `evening-digest:${today}`, eventType: 'EVENING_DIGEST' }
      );
      sent += res.sent;
    }

    // 처리한 대기 항목은 보낸 것으로 표시 (구독이 없거나 퇴사자인 경우도 다시 쌓이지 않도록)
    const ids = rows.map((r) => r.id);
    for (let i = 0; i < ids.length; i += 500) {
      const { error: markError } = await supabase
        .from('push_pending_changes')
        .update({ sent_at: new Date().toISOString() })
        .in('id', ids.slice(i, i + 500));
      if (markError) throw markError;
    }

    return NextResponse.json({ users: byUser.size, rows: rows.length, sent });
  } catch (err) {
    console.error('[evening-digest] 실패:', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: '저녁 묶음 알림 처리 중 오류가 발생했습니다.' }, { status: 500 });
  }
}
