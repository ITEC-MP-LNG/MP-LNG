
import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { createHash, randomInt } from 'crypto';
import {
  AUTH_COOKIE_NAME,
  verifySessionToken,
  getSupabaseAdmin,
} from '@/lib/authSecurity';

export const runtime = 'nodejs';

export async function POST(_request: NextRequest) {
  try {
    // 기존 로그인 세션 확인
    const cookieStore = await cookies();
    const token = cookieStore.get(AUTH_COOKIE_NAME)?.value;

    if (!token) {
      return NextResponse.json(
        { error: '먼저 통합현장관리에 로그인해 주세요.' },
        { status: 401 }
      );
    }

    const session = verifySessionToken(token);

    if (!session) {
      return NextResponse.json(
        { error: '로그인 세션이 만료되었습니다.' },
        { status: 401 }
      );
    }

    const supabase = getSupabaseAdmin();

    // 세션의 직원 ID로 본인 계정 확인
    const { data: user, error: userError } = await supabase
      .from('app_users')
      .select('id, department')
      .eq('id', session.sub)
      .maybeSingle();

    if (userError || !user) {
      return NextResponse.json(
        { error: '직원 계정을 확인할 수 없습니다.' },
        { status: 403 }
      );
    }

    if (user.department === '퇴사자') {
      return NextResponse.json(
        { error: '퇴사 처리된 계정은 연결할 수 없습니다.' },
        { status: 403 }
      );
    }

    // 기존 미사용 연결 코드 정리
    const { error: deleteError } = await supabase
      .from('kakao_link_codes')
      .delete()
      .eq('employee_id', user.id)
      .is('used_at', null);

    if (deleteError) {
      console.error('[Kakao 연결 코드 정리 오류]', deleteError);
        return NextResponse.json(
        { error: '기존 연결 코드를 정리하지 못했습니다.' },
        { status: 500 }
      );
    }

    // 8자리 일회용 코드 생성
    const code = String(randomInt(10000000, 100000000));
    const codeHash = createHash('sha256')
      .update(code)
      .digest('hex');

    // 유효시간 5분
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000);

    const { error: insertError } = await supabase
      .from('kakao_link_codes')
      .insert({
        employee_id: user.id,
        code_hash: codeHash,
        expires_at: expiresAt.toISOString(),
      });

    if (insertError) {
      return NextResponse.json(
        { error: '연결 코드를 발급하지 못했습니다.' },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        code,
        expiresAt: expiresAt.toISOString(),
        message: '카카오 연결 코드가 발급되었습니다.',
      },
      {
        headers: {
          'Cache-Control': 'no-store',
        },
      }
    );
  } catch {
    return NextResponse.json(
      { error: '연결 코드 발급 중 서버 오류가 발생했습니다.' },
      { status: 500 }
    );
  }
}
