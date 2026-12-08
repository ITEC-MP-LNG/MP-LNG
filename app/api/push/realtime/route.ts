import { NextRequest, NextResponse } from 'next/server';
import webpush from 'web-push';
import { AUTH_COOKIE_NAME, getSupabaseAdmin, verifySessionToken } from '@/lib/authSecurity';

export const runtime = 'nodejs';
export const maxDuration = 120;

const EVENT_TYPES = new Set(['DAILY', 'VEHICLE_PARKING', 'TRAINING', 'EVENT', 'TASK_STARTED']);
const MAX_RECIPIENTS = 100;

function json(status: number, body: Record<string, unknown>) {
  return NextResponse.json(body, { status });
}

export async function POST(req: NextRequest) {
  try {
    const token = req.cookies.get(AUTH_COOKIE_NAME)?.value;
    if (!token) return json(401, { error: '로그인이 필요합니다.' });
    const session = verifySessionToken(token);
    if (!session) return json(401, { error: '로그인 세션이 만료되었습니다.' });

    const supabase = getSupabaseAdmin();
    const { data: actor, error: actorError } = await supabase
      .from('app_users').select('id, name, role, department').eq('id', session.sub).maybeSingle();
    if (actorError || !actor || actor.department === '퇴사자') return json(403, { error: '사용자 확인에 실패했습니다.' });
    // 일반 이벤트 발송은 관리자 전용. 업무 시작 알림은 로그인한 직원의 시스템 요청으로 허용.
    const body = await req.json();
    const eventType = String(body?.eventType || '');
    if (eventType !== 'TASK_STARTED' && actor.role !== 'ADMIN' && actor.role !== '관리자') {
      return json(403, { error: '관리자만 실시간 알림 전송을 요청할 수 있습니다.' });
    }

    const title = String(body?.title || '').trim();
    const message = String(body?.message || '').trim();
    const recipientIds = Array.isArray(body?.recipientIds) ? body.recipientIds.map(String) : [];
    const eventKey = String(body?.eventKey || '').trim();

    if (!EVENT_TYPES.has(eventType) || !title || !message || !eventKey || recipientIds.length === 0 || recipientIds.length > MAX_RECIPIENTS) {
      return json(400, { error: '알림 데이터가 올바르지 않습니다.' });
    }
    if (title.length > 80 || message.length > 500 || eventKey.length > 200) return json(400, { error: '알림 길이 제한을 초과했습니다.' });
    if (new Set(recipientIds).size !== recipientIds.length) return json(400, { error: '중복 대상자가 포함되어 있습니다.' });

    // 업무 시작 알림만 서버 요청을 유지하며 1분 대기 후 발송합니다.
    if (eventType === 'TASK_STARTED') {
      await new Promise(resolve => setTimeout(resolve, 60_000));
    }

    const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    const privateKey = process.env.VAPID_PRIVATE_KEY;
    const subject = process.env.VAPID_SUBJECT || 'mailto:admin@example.com';
    if (!publicKey || !privateKey) return json(500, { error: 'VAPID 환경변수가 설정되지 않았습니다.' });
    webpush.setVapidDetails(subject, publicKey, privateKey);

    const { data: users, error: usersError } = await supabase.from('app_users')
      .select('id').in('id', recipientIds).neq('department', '퇴사자');
    if (usersError) return json(500, { error: '알림 대상 조회에 실패했습니다.' });
    const allowedIds = (users || []).map((u: { id: string }) => u.id);
    if (!allowedIds.length) return json(200, { sent: 0, message: '유효한 수신자가 없습니다.' });

    const { data: subs, error: subError } = await supabase.from('push_subscriptions')
      .select('id, user_id, subscription').in('user_id', allowedIds);
    if (subError) return json(500, { error: '푸시 구독 조회에 실패했습니다.' });

    // Idempotency is backed by the small table supplied in the accompanying SQL.
    const { data: claims, error: claimError } = await supabase.from('realtime_push_sent')
      .upsert(allowedIds.map((user_id: string) => ({ event_key: eventKey, user_id, event_type: eventType })), { onConflict: 'event_key,user_id', ignoreDuplicates: true })
      .select('user_id');
    if (claimError) return json(500, { error: '중복 발송 방지 기록에 실패했습니다.' });
    const claimedIds = new Set((claims || []).map((c: { user_id: string }) => c.user_id));
    // If unique conflicts occurred, only rows successfully inserted by this request are sent.
    const targets = (subs || []).filter((s: any) => claimedIds.has(s.user_id));

    const payload = JSON.stringify({ title, body: message, url: '/', tag: `mp-lng-${eventType}-${eventKey}` });
    let sent = 0;
    const expired: string[] = [];
    await Promise.all(targets.map(async (s: any) => {
      try {
        await webpush.sendNotification(s.subscription, payload);
        sent++;
      } catch (e: any) {
        if (e?.statusCode === 404 || e?.statusCode === 410) expired.push(s.id);
      }
    }));
    if (expired.length) await supabase.from('push_subscriptions').delete().in('id', expired);
    return json(200, { sent, recipients: allowedIds.length, expiredSubscriptionsRemoved: expired.length });
  } catch (e) {
    console.error('[realtime-push] request failed');
    return json(500, { error: '실시간 푸시 처리 중 오류가 발생했습니다.' });
  }
}
