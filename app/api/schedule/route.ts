import { after, NextRequest, NextResponse } from 'next/server';
import { AUTH_COOKIE_NAME, getSupabaseAdmin, verifySessionToken } from '@/lib/authSecurity';
import { findAllActiveUsers, sendPushToUsers } from '@/lib/push';
import { SCHEDULE_ENABLED, SCHEDULE_MENU_ENABLED, todayKey } from '@/lib/workSchedule';

export const runtime = 'nodejs';

// 근무표 조회와 저장은 모두 이 API를 거칩니다.
// 로그인 세션으로 본인을 확인하고, 권한 확인과 처리는 DB 함수 schedule_api가 한 번의 호출로 끝냅니다.
//  전 직원   : me(본인 근무표), today(오늘 근무/휴무 아이디), leave·leave-many(연차·반차·대휴), offdays(근무표 휴무 날짜)
//  관리자    : manage(전체 근무표 보기·다운로드), cabin(업무 화면의 CABIN 편성), ship(호선별 근무자 검색)
//  권한자만  : upload-many(엑셀의 모든 달 저장), upload, set-days, link, decide(대휴 승인), history-delete(휴가 내역 지우기), set-cabin(CABIN 인원·업무 내용 수정), set-managers(권한 부여, 최초 담당자만)
const ACTIONS = new Set(['me', 'today', 'cabin', 'leave', 'manage', 'upload', 'set-days', 'link', 'decide', 'set-managers', 'set-cabin', 'history-delete', 'leave-many', 'offdays', 'upload-many', 'ship']);

// 근무표 메뉴를 공개하기 전에는 읽기와, 이름 메뉴·구성원 화면의 오늘 근무중/휴무 바꾸기만 됩니다.
const READ_ACTIONS = new Set(['me', 'today', 'cabin', 'offdays']);
const allowedWithoutMenu = (action: string, payload: { date?: unknown; kind?: unknown } | null | undefined) =>
  READ_ACTIONS.has(action) || (action === 'leave' && payload?.date === todayKey() && [null, undefined, '휴무', '근무'].includes(payload?.kind as string | null | undefined));

const fail = (error: string, status: number) => NextResponse.json({ success: false, error }, { status });

type LeaveNotice = { ids: string[]; name: string; date: string; dates?: string[]; kind: string; action: 'add' | 'cancel' };

/** 직원이 휴가를 등록·취소하면 근무표 권한자에게 알립니다. (응답을 보낸 뒤 발송하므로 직원은 기다리지 않음) */
function notifyManagers(notice: LeaveNotice) {
  const label = (date: string) => {
    const day = new Date(`${date}T00:00:00Z`);
    return `${day.getUTCMonth() + 1}/${day.getUTCDate()}(${'일월화수목금토'[day.getUTCDay()]})`;
  };
  const dates = notice.dates?.length ? notice.dates : [notice.date];
  const when = dates.length > 1 ? `${label(dates[0])} 외 ${dates.length - 1}일` : label(dates[0]);
  const what = notice.action === 'cancel' ? '취소' : notice.kind === '대휴' ? '신청' : '등록';
  after(async () => {
    try {
      await sendPushToUsers(getSupabaseAdmin(), notice.ids, {
        title: `[${notice.kind} ${what}] ${notice.name} ${when}`,
        body: notice.kind === '대휴' && notice.action === 'add' ? '근무표에서 승인 또는 반려해 주세요.' : `${notice.name}님이 ${dates.map(label).join(', ')} ${notice.kind}를 ${what}했습니다.`,
        tag: `leave-${notice.name}-${dates[0]}-${Date.now()}`,
      });
    } catch (error) {
      console.error('휴가 알림 발송 실패:', error instanceof Error ? error.message : 'unknown');
    }
  });
}

/** 근무표를 올리면 전 직원에게 알립니다. (올릴 때 '알림 보내기'를 끄면 보내지 않음) */
function notifyUploaded(all: { month: string; changed: boolean }[]) {
  // 지난달 근무표만 올린 것이 아니면 이번 달부터의 근무표만 알립니다.
  const thisMonth = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 7);
  const items = all.some((item) => item.month >= thisMonth) ? all.filter((item) => item.month >= thisMonth) : all;
  const months = items.map((item) => item.month).sort();
  const changed = items.every((item) => item.changed);
  const label = months.length > 3 ? `${months.length}개월분` : months.map((month) => `${Number(month.slice(0, 4))}년 ${Number(month.slice(5, 7))}월`).join(', ');
  const what = changed ? '변경' : '등록';
  after(async () => {
    try {
      const db = getSupabaseAdmin();
      const users = await findAllActiveUsers(db);
      await sendPushToUsers(db, users.map((user) => user.id), {
        title: `[근무표 ${what}] ${label}`,
        body: `${label} 근무표가 ${what}되었습니다. 앱에서 이름을 누르고 '근무표 보기'에서 확인하세요.`,
        tag: `schedule-${months[0]}-${Date.now()}`,
      });
    } catch (error) {
      console.error('근무표 알림 발송 실패:', error instanceof Error ? error.message : 'unknown');
    }
  });
}

export async function POST(request: NextRequest) {
  if (!SCHEDULE_ENABLED) return fail('근무표는 아직 사용할 수 없습니다.', 404);
  try {
    const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
    const session = token ? verifySessionToken(token) : null;
    if (!session) return fail('로그인이 만료되었습니다. 다시 로그인해 주세요.', 401);

    const body = await request.json().catch(() => null);
    const action = String(body?.action || '');
    if (!ACTIONS.has(action)) return fail('지원하지 않는 요청입니다.', 400);
    if (!SCHEDULE_MENU_ENABLED && !allowedWithoutMenu(action, body?.payload)) return fail('근무표는 아직 사용할 수 없습니다.', 404);

    const db = getSupabaseAdmin();
    const { data, error } = action === 'upload-many'
      ? await db.rpc('schedule_upload_many', { p_actor: session.sub, p: body?.payload ?? {} })
      : action === 'leave-many'
      ? await db.rpc('schedule_leave_many', { p_actor: session.sub, p: body?.payload ?? {} })
      : await db.rpc('schedule_api', { p_actor: session.sub, p_action: action, p: body?.payload ?? {} });
    if (error) {
      console.error('근무표 처리 오류:', action, error.code, error.message);
      return fail('근무표를 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.', 500);
    }
    if (data?.error) return fail(String(data.error), Number(data.code) || 400);
    const { notify, ...result } = data ?? {};
    if (notify?.ids?.length) notifyManagers(notify);
    if (action === 'upload-many' && body.payload.announce === true) {
      notifyUploaded(body.payload.items.map((item: { month: string; changed?: boolean }) => ({ month: String(item.month), changed: item.changed === true })));
    }
    return NextResponse.json({ success: true, ...result }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('근무표 API 오류:', error instanceof Error ? error.message : 'unknown');
    return fail('근무표 처리 중 서버 오류가 발생했습니다.', 500);
  }
}
