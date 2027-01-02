// 서버 전용 웹 푸시 공용 모듈
// - push_subscriptions 실제 구조(user_id, endpoint, p256dh, auth)에 맞춰 발송합니다.
// - eventKey를 주면 push_event_log 테이블로 "같은 알림은 한 사람에게 한 번만" 보장합니다.
import webpush from 'web-push';
import type { SupabaseClient } from '@supabase/supabase-js';

export type PushMessage = {
  title: string;
  body: string;
  url?: string;
  // 같은 tag 알림은 휴대폰에서 덮어써집니다. 알림마다 다르게 주세요.
  tag?: string;
  // 새 알림이 오면 같은 group의 이전 알림을 지웁니다. (반복 알람이 쌓이지 않고 매번 소리가 남)
  group?: string;
};

type ActiveUser = { id: string; name: string; role: string | null };
type UserRow = {
  id: string | number;
  name: string | null;
  role: string | null;
  is_retired?: boolean | null;
  is_suspended?: boolean | null;
  department?: string | null;
};
type SubRow = { user_id: string | number; endpoint: string; p256dh: string; auth: string };
type PushError = { statusCode?: number; message?: string };

const toActive = (u: UserRow): ActiveUser => ({ id: String(u.id), name: String(u.name || ''), role: u.role ?? null });

let vapidReady = false;
function ensureVapid() {
  if (vapidReady) return;
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) throw new Error('VAPID 환경변수가 설정되지 않았습니다.');
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@example.com', publicKey, privateKey);
  vapidReady = true;
}

const isActive = (u: UserRow | null | undefined) =>
  u && u.is_retired !== true && u.is_suspended !== true && u.department !== '퇴사자';

const normName = (name: unknown) => String(name || '').trim().toLowerCase();

// 업무·교육은 담당자를 "이름"으로 저장하므로 이름 → 사용자 ID로 바꿉니다.
export async function findActiveUsersByNames(
  supabase: SupabaseClient,
  names: unknown[]
): Promise<ActiveUser[]> {
  const wanted = new Set(names.map(normName).filter(Boolean));
  if (wanted.size === 0) return [];
  const { data, error } = await supabase
    .from('app_users')
    .select('id, name, role, is_retired, is_suspended, department');
  if (error) throw error;
  return ((data || []) as UserRow[])
    .filter((u) => isActive(u) && wanted.has(normName(u.name)))
    .map(toActive);
}

export async function findActiveUsersByIds(supabase: SupabaseClient, ids: string[]): Promise<ActiveUser[]> {
  if (ids.length === 0) return [];
  const { data, error } = await supabase
    .from('app_users')
    .select('id, name, role, is_retired, is_suspended, department')
    .in('id', ids);
  if (error) throw error;
  return ((data || []) as UserRow[]).filter(isActive).map(toActive);
}

export async function findAllActiveUsers(supabase: SupabaseClient): Promise<ActiveUser[]> {
  const { data, error } = await supabase
    .from('app_users')
    .select('id, name, role, is_retired, is_suspended, department');
  if (error) throw error;
  return ((data || []) as UserRow[]).filter(isActive).map(toActive);
}

export async function findActiveAdmins(supabase: SupabaseClient): Promise<ActiveUser[]> {
  const { data, error } = await supabase
    .from('app_users')
    .select('id, name, role, is_retired, is_suspended, department');
  if (error) throw error;
  return ((data || []) as UserRow[])
    .filter((u) => isActive(u) && String(u.role || '').trim().toUpperCase() === 'ADMIN')
    .map(toActive);
}

/**
 * 사용자들에게 푸시를 보냅니다.
 * options.eventKey: 주면 (eventKey, user_id) 조합으로 한 번만 발송 (반복 점검용)
 */
export async function sendPushToUsers(
  supabase: SupabaseClient,
  userIds: string[],
  message: PushMessage,
  options: { eventKey?: string; eventType?: string; ttl?: number; urgency?: 'normal' | 'high' } = {}
) {
  const uniqueIds = [...new Set(userIds.map(String).filter(Boolean))];
  const result = { requested: uniqueIds.length, sent: 0, skippedDuplicate: 0, noSubscription: 0, expiredRemoved: 0 };
  if (uniqueIds.length === 0) return result;

  ensureVapid();

  let targetIds = uniqueIds;
  if (options.eventKey) {
    const { data: claimed, error } = await supabase
      .from('push_event_log')
      .upsert(
        uniqueIds.map((user_id) => ({ event_key: options.eventKey, user_id, event_type: options.eventType || null })),
        { onConflict: 'event_key,user_id', ignoreDuplicates: true }
      )
      .select('user_id');
    if (error) throw new Error(`중복 발송 방지 기록 실패(push_event_log 테이블 확인): ${error.message}`);
    const claimedIds = new Set(((claimed || []) as Array<{ user_id: string | number }>).map((c) => String(c.user_id)));
    targetIds = uniqueIds.filter((id) => claimedIds.has(id));
    result.skippedDuplicate = uniqueIds.length - targetIds.length;
    if (targetIds.length === 0) return result;
  }

  const { data: subs, error: subError } = await supabase
    .from('push_subscriptions')
    .select('user_id, endpoint, p256dh, auth')
    .in('user_id', targetIds);
  if (subError) throw subError;

  const subRows = (subs || []) as SubRow[];
  const withSub = new Set(subRows.map((s) => String(s.user_id)));
  result.noSubscription = targetIds.filter((id) => !withSub.has(id)).length;

  const payload = JSON.stringify({
    title: message.title.slice(0, 80),
    body: message.body.slice(0, 500),
    url: message.url || '/main',
    tag: message.tag || `mp-lng-${Date.now()}`,
    ...(message.group ? { group: message.group } : {}),
  });

  const expired: string[] = [];
  await Promise.all(
    subRows.map(async (s) => {
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          payload,
          { TTL: options.ttl ?? 60 * 60 * 12, ...(options.urgency ? { urgency: options.urgency } : {}) }
        );
        result.sent += 1;
      } catch (caught) {
        const err = caught as PushError;
        if (err?.statusCode === 404 || err?.statusCode === 410) expired.push(s.endpoint);
        else console.error('[push] 발송 실패:', err?.statusCode || '', String(err?.message || '').slice(0, 120));
      }
    })
  );

  if (expired.length) {
    await supabase.from('push_subscriptions').delete().in('endpoint', expired);
    result.expiredRemoved = expired.length;
  }
  return result;
}

// 한국 날짜(YYYY-MM-DD)
export function koreaToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
}

// ── 저녁 묶음 알림 ─────────────────────────────────────────────
// 내일 이후 일정의 변경은 바로 보내지 않고 모았다가 저녁에 한 번에 보냅니다.
// 이 시각(한국 시간) 이후의 변경은 묶음이 이미 나갔을 수 있으므로 즉시 보냅니다.
// vercel.json 의 crons 시각(UTC 08:00 = 한국 17:00)과 맞춰 두세요.
const DIGEST_HOUR_KST = 17;

function koreaHour() {
  return Number(
    new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', hour: '2-digit', hourCycle: 'h23' }).format(new Date())
  );
}

/** 일정 날짜를 보고 "지금 바로 보낼지" 결정합니다. 오늘(또는 진행 중) 일정이거나 17시 이후면 즉시. */
export function shouldSendNow(startDate: string | null | undefined) {
  const today = koreaToday();
  if (!startDate || String(startDate).slice(0, 10) <= today) return true;
  return koreaHour() >= DIGEST_HOUR_KST;
}

export type ChangeKind = 'added' | 'changed' | 'removed' | 'deleted';

/**
 * 아직 안 보낸 변경이 있는데 또 바뀐 경우 하나로 합칩니다. null = 알릴 필요 없음.
 * 예) 배정(아직 안 알림) → 제외 : 알릴 것 없음 / 배정 → 변경 : 여전히 "배정"
 */
function mergeChange(prev: ChangeKind | undefined, next: ChangeKind): ChangeKind | null {
  if (!prev) return next;
  if (prev === 'added') return next === 'removed' || next === 'deleted' ? null : 'added';
  if (prev === 'changed') return next === 'removed' || next === 'deleted' ? next : 'changed';
  if (prev === 'removed') return next === 'added' || next === 'changed' ? 'changed' : 'removed';
  return next; // prev === 'deleted'
}

type PendingMeta = {
  refKind: 'TASK' | 'EDUCATION';
  refId: string;
  title: string;
  refDate?: string | null;
  timeSlot?: string | null;
};

export async function queuePendingChanges(
  supabase: SupabaseClient,
  userIds: string[],
  change: ChangeKind,
  meta: PendingMeta
) {
  const ids = [...new Set(userIds.map(String).filter(Boolean))];
  if (ids.length === 0) return { queued: 0 };

  const { data: existing, error } = await supabase
    .from('push_pending_changes')
    .select('id, user_id, change')
    .eq('ref_kind', meta.refKind)
    .eq('ref_id', meta.refId)
    .is('sent_at', null)
    .in('user_id', ids);
  if (error) throw new Error(`묶음 알림 대기열 조회 실패(push_pending_changes 테이블 확인): ${error.message}`);

  const prevByUser = new Map<string, ChangeKind>();
  const oldRowIds: number[] = [];
  for (const row of (existing || []) as Array<{ id: number; user_id: string; change: ChangeKind }>) {
    prevByUser.set(String(row.user_id), row.change);
    oldRowIds.push(row.id);
  }

  const rows = ids
    .map((user_id) => ({ user_id, change: mergeChange(prevByUser.get(user_id), change) }))
    .filter((r): r is { user_id: string; change: ChangeKind } => r.change !== null)
    .map((r) => ({
      user_id: r.user_id,
      change: r.change,
      ref_kind: meta.refKind,
      ref_id: meta.refId,
      title: meta.title.slice(0, 80),
      ref_date: meta.refDate ? String(meta.refDate).slice(0, 10) : null,
      time_slot: meta.timeSlot ? String(meta.timeSlot).slice(0, 30) : null,
    }));

  if (oldRowIds.length) {
    const { error: delError } = await supabase.from('push_pending_changes').delete().in('id', oldRowIds);
    if (delError) throw delError;
  }
  if (rows.length) {
    const { error: insError } = await supabase.from('push_pending_changes').insert(rows);
    if (insError) throw insError;
  }
  return { queued: rows.length };
}
