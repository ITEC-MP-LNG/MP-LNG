import { after, NextRequest, NextResponse } from 'next/server';
import { AUTH_COOKIE_NAME, getSupabaseAdmin, verifySessionToken } from '@/lib/authSecurity';
import { findActiveAdmins, sendPushToUsers } from '@/lib/push';
import { blockReasonOf, splitBlock } from '@/lib/taskReport';

export const runtime = 'nodejs';

// 업무(tasks)·휴지통(task_trash)의 저장과 삭제는 모두 이 API를 거칩니다.
// 로그인 세션으로 본인을 확인하고, 권한 확인과 저장은 DB 함수 task_api가 한 번의 호출로 처리합니다.
const ACTIONS = new Set([
  'my-status', 'my-remarks', 'my-night',
  'update', 'insert', 'exclude-workers', 'delete', 'delete-weekly-month',
  'trash-list', 'trash-restore', 'trash-purge', 'forward-remark',
]);

const fail = (error: string, status: number) => NextResponse.json({ success: false, error }, { status });

/** 직원이 '진행 안 됨'을 누르면 관리자에게 알립니다. 문구는 DB에 저장된 업무로 만듭니다. (응답을 보낸 뒤 발송) */
function notifyBlocked(task: { id: string; title?: string; category?: string; cargo_hold?: string; status?: string; remarks?: string }, actorId: string) {
  const reason = blockReasonOf(task);
  if (!reason) return;
  after(async () => {
    try {
      const db = getSupabaseAdmin();
      const admins = (await findActiveAdmins(db)).map((user) => user.id).filter((id) => id !== actorId);
      await sendPushToUsers(db, admins, {
        title: `[진행 안 됨] ${[task.category, task.cargo_hold].filter(Boolean).join(' ')} ${task.title || ''}`.trim(),
        body: `${reason} (${splitBlock(task.remarks).by})`,
        tag: `blocked-${task.id}`,
      });
    } catch (error) {
      console.error('진행 안 됨 알림 발송 실패:', error instanceof Error ? error.message : 'unknown');
    }
  });
}

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
    const session = token ? verifySessionToken(token) : null;
    if (!session) return fail('로그인이 만료되었습니다. 다시 로그인해 주세요.', 401);

    const body = await request.json().catch(() => null);
    const action = String(body?.action || '');
    if (!ACTIONS.has(action)) return fail('지원하지 않는 요청입니다.', 400);

    const db = getSupabaseAdmin();
    const { data, error } = action === 'forward-remark'
      ? await db.rpc('task_forward_remark', { p_actor: session.sub, p: body?.payload ?? {} })
      : await db.rpc('task_api', { p_actor: session.sub, p_action: action, p: body?.payload ?? {} });
    if (error) {
      console.error('업무 저장 오류:', action, error.code, error.message);
      return fail('업무를 처리하지 못했습니다. 입력 내용을 확인한 뒤 다시 시도해 주세요.', 500);
    }
    if (data?.error) return fail(String(data.error), Number(data.code) || 400);
    if (action === 'my-status' && body?.payload?.notifyBlocked === true && data?.rows?.[0]) notifyBlocked(data.rows[0], session.sub);
    return NextResponse.json({ success: true, ...data }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('업무 API 오류:', error instanceof Error ? error.message : 'unknown');
    return fail('업무 처리 중 서버 오류가 발생했습니다.', 500);
  }
}
