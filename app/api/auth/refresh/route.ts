import { NextRequest, NextResponse } from 'next/server';
import {
  AUTH_COOKIE_NAME,
  SESSION_DURATION,
  createSessionToken,
  verifySessionToken,
} from '@/lib/authSecurity';

export const runtime = 'nodejs';

// 사용 중 세션 연장 (메인 화면이 5분마다 /api/auth/refresh 로 호출): 쿠키만 검증하고 새로 발급합니다. Supabase 호출 0회.
// 이미 만료된 세션은 연장하지 않습니다(401).
export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
    const session = token ? verifySessionToken(token) : null;
    if (!session) {
      const response = NextResponse.json({ success: false }, { status: 401 });
      if (token) response.cookies.delete(AUTH_COOKIE_NAME);
      return response;
    }

    const response = NextResponse.json({ success: true });
    response.cookies.set(AUTH_COOKIE_NAME, createSessionToken(session.sub), {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: SESSION_DURATION,
    });
    return response;
  } catch {
    return NextResponse.json({ success: false }, { status: 500 });
  }
}
