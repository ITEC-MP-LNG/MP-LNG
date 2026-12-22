import { NextRequest, NextResponse } from 'next/server';
import {
  AUTH_COOKIE_NAME,
  createSessionToken,
  sessionMaxAge,
  verifySessionToken,
} from '@/lib/authSecurity';

export const runtime = 'nodejs';

// 앱을 열 때 한 번 호출: 쿠키만 검증합니다. Supabase 호출 0회.
// 만료 시각은 항상 다음 06:00이라 늘어나지 않으며, 이미 만료된 세션은 401입니다.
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
      maxAge: sessionMaxAge(),
    });
    return response;
  } catch {
    return NextResponse.json({ success: false }, { status: 500 });
  }
}
