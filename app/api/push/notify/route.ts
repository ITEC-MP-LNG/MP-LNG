// 업무·교육이 등록/변경/삭제될 때 담당자에게 푸시를 보냅니다.
//  - 오늘(또는 진행 중) 일정, 또는 17시 이후의 변경 → 즉시 발송
//  - 내일 이후 일정을 17시 전에 바꾼 경우 → 대기열(push_pending_changes)에 쌓았다가
//    저녁 묶음 발송(/api/cron/evening-digest, 17:00~17:59)으로 사람별 한 통에 모아 보냄
// 화면은 "어떤 업무(교육)가 바뀌었는지"만 알려 주고, 받는 사람과 문구는 서버가 DB를 다시 읽어 정합니다.
import { NextRequest, NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AUTH_COOKIE_NAME, getSupabaseAdmin, verifySessionToken } from '@/lib/authSecurity';
import {
  type ChangeKind,
  findActiveUsersByNames,
  koreaToday,
  queuePendingChanges,
  sendPushToUsers,
  shouldSendNow,
} from '@/lib/push';

export const runtime = 'nodejs';

const MAX_NAMES = 100;

function json(status: number, body: Record<string, unknown>) {
  return NextResponse.json(body, { status });
}

const cleanNames = (v: unknown) =>
  Array.isArray(v) ? v.map((s) => String(s || '').trim()).filter(Boolean).slice(0, MAX_NAMES) : [];

const norm = (s: string) => s.trim().toLowerCase();

function splitChanges(current: string[], previous: string[]) {
  const prev = new Set(previous.map(norm));
  const cur = new Set(current.map(norm));
  return {
    added: current.filter((n) => !prev.has(norm(n))),
    kept: current.filter((n) => prev.has(norm(n))),
    removed: previous.filter((n) => !cur.has(norm(n))),
  };
}

function whenText(date?: string | null, slot?: string | null) {
  return [date ? String(date).slice(5, 10).replace('-', '/') : '', slot || ''].filter(Boolean).join(' ');
}

type Target = {
  kind: 'TASK' | 'EDUCATION';
  refId: string;
  title: string;
  date: string | null;
  timeSlot: string | null;
  place?: string;
};

// 즉시 발송 문구
function immediateMessage(t: Target, change: ChangeKind) {
  const when = whenText(t.date, t.timeSlot);
  if (t.kind === 'TASK') {
    const map: Record<ChangeKind, [string, string]> = {
      added: ['업무 배정', `'${t.title}' 업무에 배정되었습니다. 앱에서 확인하세요.`],
      changed: ['업무 변경', `'${t.title}' 업무 내용이 변경되었습니다. 앱에서 확인하세요.`],
      removed: ['업무 제외', `'${t.title}' 업무 배정에서 제외되었습니다.`],
      deleted: ['업무 취소', `'${t.title}' 업무가 삭제되었습니다.`],
    };
    return { title: `[${map[change][0]}] ${when}`.trim(), body: map[change][1] };
  }
  const place = t.place ? ` (${t.place})` : '';
  const map: Record<ChangeKind, [string, string]> = {
    added: ['교육 안내', `'${t.title}'${place} 교육 대상자로 지정되었습니다.`],
    changed: ['교육 변경', `'${t.title}'${place} 교육 일정이 변경되었습니다. 앱에서 확인하세요.`],
    removed: ['교육 제외', `'${t.title}' 교육 대상에서 제외되었습니다.`],
    deleted: ['교육 취소', `'${t.title}' 교육이 취소되었습니다.`],
  };
  return { title: `[${map[change][0]}] ${when}`.trim(), body: map[change][1] };
}

async function dispatch(
  supabase: SupabaseClient,
  target: Target,
  groups: Array<[ChangeKind, string[]]>,
  excludeUserId: string
) {
  const now = shouldSendNow(target.date);
  const tag = `${target.kind.toLowerCase()}-${target.refId}-${Date.now()}`;
  const result: Record<string, unknown> = { mode: now ? 'immediate' : 'evening-digest' };

  for (const [change, names] of groups) {
    if (names.length === 0) continue;
    // 저장한 본인은 보통 제외합니다. 시험할 때는 .env.local 에 PUSH_NOTIFY_INCLUDE_SELF=1
    const includeSelf = process.env.PUSH_NOTIFY_INCLUDE_SELF === '1';
    const users = (await findActiveUsersByNames(supabase, names))
      .map((u) => u.id)
      .filter((id) => includeSelf || id !== excludeUserId);
    if (users.length === 0) {
      result[change] = { sent: 0, note: '받을 사람 없음 (저장한 본인만 배정되었거나, 이름이 사용자 목록과 다름)' };
      continue;
    }

    result[change] = now
      ? await sendPushToUsers(supabase, users, { ...immediateMessage(target, change), tag })
      : await queuePendingChanges(supabase, users, change, {
          refKind: target.kind,
          refId: target.refId,
          title: target.title,
          refDate: target.date,
          timeSlot: target.timeSlot,
        });
  }
  return result;
}

export async function POST(req: NextRequest) {
  try {
    const token = req.cookies.get(AUTH_COOKIE_NAME)?.value;
    const session = token ? verifySessionToken(token) : null;
    if (!session) return json(401, { error: '로그인이 필요합니다.' });

    const supabase = getSupabaseAdmin();
    const { data: actor } = await supabase
      .from('app_users')
      .select('id, role, is_suspended, department')
      .eq('id', session.sub)
      .maybeSingle();
    if (!actor || actor.is_suspended || actor.department === '퇴사자') return json(403, { error: '사용자 확인 실패' });
    const actorId = String(actor.id);
    const isAdmin = String(actor.role || '').trim().toUpperCase() === 'ADMIN';

    const body = await req.json().catch(() => ({}));
    const kind = String(body?.kind || '');
    const action = body?.action === 'created' ? 'created' : 'updated';
    const previousNames = cleanNames(body?.previousNames);
    const today = koreaToday();

    // ── 업무 등록·수정 ──────────────────────────────
    if (kind === 'TASK') {
      const taskId = String(body?.taskId || '');
      if (!taskId) return json(400, { error: 'taskId가 필요합니다.' });
      const { data: task, error } = await supabase
        .from('tasks')
        .select('id, title, start_date, end_date, time_slot, status, task_type, assigned_names, day_workers, evening_workers, night_workers, created_by_id')
        .eq('id', taskId)
        .maybeSingle();
      if (error) throw error;
      if (!task) return json(404, { error: '업무를 찾을 수 없습니다.' });
      if (!isAdmin && String(task.created_by_id || '') !== actorId) return json(403, { error: '권한이 없습니다.' });

      // 지난 업무나 완료된 업무를 고칠 때는 알리지 않습니다.
      const lastDate = String(task.end_date || task.start_date || '');
      if (task.status === 'COMPLETED' || (lastDate && lastDate < today)) {
        return json(200, { skipped: '지난 업무 또는 완료된 업무' });
      }

      const current = task.task_type === 'CABIN'
        ? [...cleanNames(task.day_workers), ...cleanNames(task.evening_workers), ...cleanNames(task.night_workers)]
        : cleanNames(task.assigned_names);
      const { added, kept, removed } = action === 'created'
        ? { added: current, kept: [] as string[], removed: [] as string[] }
        : splitChanges(current, previousNames);

      return json(200, await dispatch(
        supabase,
        { kind: 'TASK', refId: String(task.id), title: String(task.title || '업무'), date: task.start_date, timeSlot: task.time_slot },
        [['added', added], ['changed', kept], ['removed', removed]],
        actorId
      ));
    }

    // ── 업무 삭제 (삭제 뒤라 DB에 없으므로 화면이 보낸 정보 사용 → 관리자만) ──
    if (kind === 'TASK_DELETED') {
      if (!isAdmin) return json(200, { skipped: '관리자만 삭제 알림을 보냅니다.' });
      const date = String(body?.date || '').slice(0, 10) || null;
      if (date && date < today) return json(200, { skipped: '지난 업무' });
      const taskId = String(body?.taskId || '').slice(0, 64) || `deleted-${Date.now()}`;
      return json(200, await dispatch(
        supabase,
        {
          kind: 'TASK',
          refId: taskId,
          title: String(body?.title || '업무').slice(0, 40),
          date,
          timeSlot: String(body?.timeSlot || '').slice(0, 20) || null,
        },
        [['deleted', cleanNames(body?.names)]],
        actorId
      ));
    }

    // ── 교육 등록·수정 ──────────────────────────────
    if (kind === 'EDUCATION') {
      if (!isAdmin) return json(403, { error: '관리자만 교육 알림을 보낼 수 있습니다.' });
      const educationId = String(body?.educationId || '');
      if (!educationId) return json(400, { error: 'educationId가 필요합니다.' });
      const { data: edu, error } = await supabase
        .from('educations')
        .select('id, title, edu_date, time_slot, location, assigned_workers')
        .eq('id', educationId)
        .maybeSingle();
      if (error) throw error;
      if (!edu) return json(404, { error: '교육을 찾을 수 없습니다.' });
      if (edu.edu_date && String(edu.edu_date) < today) return json(200, { skipped: '지난 교육' });

      const current = cleanNames(edu.assigned_workers);
      const { added, kept, removed } = action === 'created'
        ? { added: current, kept: [] as string[], removed: [] as string[] }
        : splitChanges(current, previousNames);

      return json(200, await dispatch(
        supabase,
        {
          kind: 'EDUCATION',
          refId: String(edu.id),
          title: String(edu.title || '교육'),
          date: edu.edu_date,
          timeSlot: edu.time_slot,
          place: edu.location || undefined,
        },
        [['added', added], ['changed', kept], ['removed', removed]],
        actorId
      ));
    }

    // ── 교육 삭제 (삭제 뒤라 DB에 없으므로 화면이 보낸 정보 사용 → 관리자만) ──
    if (kind === 'EDUCATION_DELETED') {
      if (!isAdmin) return json(403, { error: '관리자만 교육 알림을 보낼 수 있습니다.' });
      const date = String(body?.date || '').slice(0, 10) || null;
      if (date && date < today) return json(200, { skipped: '지난 교육' });
      const educationId = String(body?.educationId || '').slice(0, 64) || `deleted-${Date.now()}`;
      return json(200, await dispatch(
        supabase,
        {
          kind: 'EDUCATION',
          refId: educationId,
          title: String(body?.title || '교육').slice(0, 40),
          date,
          timeSlot: String(body?.timeSlot || '').slice(0, 20) || null,
        },
        [['deleted', cleanNames(body?.names)]],
        actorId
      ));
    }

    return json(400, { error: '알 수 없는 알림 종류입니다.' });
  } catch (err) {
    console.error('[push/notify] 실패:', err instanceof Error ? err.message : err);
    return json(500, { error: '알림 발송 중 오류가 발생했습니다.' });
  }
}
