import { NextRequest, NextResponse } from 'next/server';
import { AUTH_COOKIE_NAME, getSupabaseAdmin, verifySessionToken } from '@/lib/authSecurity';

export const runtime = 'nodejs';

// 근무표 조회와 저장은 모두 이 API를 거칩니다.
// 로그인 세션으로 본인을 확인하고, 권한 확인과 처리는 DB 함수 schedule_api가 한 번의 호출로 끝냅니다.
//  전 직원   : me(본인 근무표), today(오늘 근무/휴무 아이디), leave(연차·반차·대휴)
//  관리자    : manage(전체 근무표 보기·다운로드), cabin(업무 화면의 CABIN 편성)
//  권한자만  : upload, set-days, link, decide(연차·반차·대휴 승인), set-cabin(CABIN 인원 수정), set-managers(권한 부여, 최초 담당자만)
const ACTIONS = new Set(['me', 'today', 'cabin', 'leave', 'manage', 'upload', 'set-days', 'link', 'decide', 'set-managers', 'set-cabin']);

const fail = (error: string, status: number) => NextResponse.json({ success: false, error }, { status });

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
    const session = token ? verifySessionToken(token) : null;
    if (!session) return fail('로그인이 만료되었습니다. 다시 로그인해 주세요.', 401);

    const body = await request.json().catch(() => null);
    const action = String(body?.action || '');
    if (!ACTIONS.has(action)) return fail('지원하지 않는 요청입니다.', 400);

    const { data, error } = await getSupabaseAdmin().rpc('schedule_api', {
      p_actor: session.sub, p_action: action, p: body?.payload ?? {},
    });
    if (error) {
      console.error('근무표 처리 오류:', action, error.code, error.message);
      return fail('근무표를 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.', 500);
    }
    if (data?.error) return fail(String(data.error), Number(data.code) || 400);
    return NextResponse.json({ success: true, ...data }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('근무표 API 오류:', error instanceof Error ? error.message : 'unknown');
    return fail('근무표 처리 중 서버 오류가 발생했습니다.', 500);
  }
}
