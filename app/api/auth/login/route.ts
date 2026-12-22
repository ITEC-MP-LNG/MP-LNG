import { NextRequest, NextResponse } from 'next/server';
import { createHmac } from 'crypto';
import { cookies } from 'next/headers';
import {
  AUTH_COOKIE_NAME,
  createSessionToken,
  sessionMaxAge,
  getSupabaseAdmin,
  hashPassword,
  verifyPassword,
} from '@/lib/authSecurity';

export const runtime = 'nodejs';

// 아이디가 없는지, 비밀번호가 틀렸는지 구분할 수 없도록 같은 문구를 사용합니다.
const LOGIN_FAILED = '아이디 또는 비밀번호가 일치하지 않습니다.';

// 10분 동안의 실패 허용 횟수. 회사 와이파이는 여러 명이 같은 IP를 쓰므로 IP 기준은 넉넉하게 둡니다.
const WINDOW_SECONDS = 10 * 60;
const LIMITS = [5, 60, 30]; // [같은 아이디+IP, 같은 IP, 같은 아이디]

function attemptKeys(request: NextRequest, userCode: string): string[] {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error('AUTH_SECRET 환경변수가 설정되지 않았습니다.');
  const ip = (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
  const id = userCode.toLowerCase();
  return [`pair|${id}|${ip}`, `ip|${ip}`, `id|${id}`]
    .map((value) => createHmac('sha256', secret).update(`login:${value}`).digest('base64url'));
}

function legacyPasswordMatches(input: string, data: any): boolean {
  const candidates = [data.password, data.birth_date]
    .filter((value) => value !== undefined && value !== null && String(value).trim() !== '')
    .map((value) => String(value).trim());

  const normalizedInput = input.replace(/[^0-9]/g, '');
  return candidates.some((candidate) => {
    if (candidate === input) return true;
    const digits = candidate.replace(/[^0-9]/g, '');
    return digits.length === 8 && digits === normalizedInput;
  });
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const userCode = String(body?.userCode || '').trim();
    const password = String(body?.password ?? '');

    if (!userCode || !password.trim()) {
      return NextResponse.json(
        { error: '아이디와 비밀번호를 입력해 주세요.' },
        { status: 400 }
      );
    }
    if (password.length > 256 || userCode.length > 64) {
      return NextResponse.json({ error: '아이디 또는 비밀번호 형식이 올바르지 않습니다.' }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();

    // 시도 횟수 확인과 직원 조회를 한 번의 호출로 처리합니다. 아이디는 대소문자만 무시하고 정확히 비교합니다.
    const keys = attemptKeys(request, userCode);
    const { data: begin, error } = await supabase.rpc('login_begin', {
      p_keys: keys, p_limits: LIMITS, p_window_seconds: WINDOW_SECONDS, p_user_code: userCode,
    });
    if (error) {
      console.error('로그인 DB 조회 오류:', error.message);
      return NextResponse.json(
        { error: '로그인 정보를 확인하는 중 오류가 발생했습니다.' },
        { status: 500 }
      );
    }
    const waitSeconds = Number(begin?.wait || 0);
    if (waitSeconds > 0) {
      return NextResponse.json(
        { error: `로그인 시도가 많아 잠시 제한되었습니다. 약 ${Math.ceil(waitSeconds / 60)}분 뒤에 다시 시도해 주세요.` },
        { status: 429, headers: { 'Retry-After': String(waitSeconds) } }
      );
    }
    const data = begin?.user;
    if (!data) {
      await hashPassword(password); // 아이디 유무에 따라 응답 시간이 달라지지 않게 합니다.
      return NextResponse.json({ error: LOGIN_FAILED }, { status: 401 });
    }

    const targetId = data.id;
    if (!targetId) throw new Error('사용자 ID를 확인할 수 없습니다.');

    let mustChangePassword = Boolean(data.must_change_password);
    let migrationHash: string | null = null;

    if (data.password_hash) {
      const valid = await verifyPassword(password, String(data.password_hash));
      if (!valid) {
        return NextResponse.json({ error: LOGIN_FAILED }, { status: 401 });
      }
    } else {
      // 기존 생년월일 비밀번호는 해시가 없는 계정에 한해 1회 전환 로그인에만 허용합니다.
      migrationHash = await hashPassword(password);
      if (!legacyPasswordMatches(password, data)) {
        return NextResponse.json({ error: LOGIN_FAILED }, { status: 401 });
      }
      mustChangePassword = true;
    }

    // 계정 상태는 비밀번호가 맞을 때만 알려 줍니다.
    if (data.department === '퇴사자') {
      return NextResponse.json({ error: '퇴사 처리된 계정입니다. 관리자에게 문의해 주세요.' }, { status: 403 });
    }
    if (data.is_suspended) {
      return NextResponse.json({ error: '정지된 계정입니다. 관리자에게 문의해 주세요.' }, { status: 403 });
    }

    // 로그인 시각 저장과 실패 횟수 초기화를 한 번의 호출로 처리합니다.
    const { error: updateError } = await supabase.rpc('login_success', {
      p_keys: keys, p_user_id: String(targetId), p_password_hash: migrationHash,
    });

    if (updateError) {
      console.error('로그인 정보 저장 오류:', updateError.message);
      return NextResponse.json(
        { error: '로그인 정보를 저장하지 못했습니다. 다시 시도해 주세요.' },
        { status: 500 }
      );
    }

    const userInfo = {
      id: String(targetId),
      name: data.name || '사용자',
      role: data.role || 'USER',
      email: data.email || '',
      department: data.department || '',
      job_title: data.job_title || '',
      join_date: data.join_date || '',
      career_start_date: data.career_start_date || '',
      work_status: data.work_status || '',
      must_change_password: mustChangePassword,
    };

    const token = createSessionToken(String(targetId));
    const cookieStore = await cookies();
    cookieStore.set(AUTH_COOKIE_NAME, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: sessionMaxAge(),
    });

    return NextResponse.json({ success: true, user: userInfo });
  } catch (error) {
    console.error('서버 로그인 오류:', error instanceof Error ? error.message : 'unknown');
    return NextResponse.json(
      { error: '로그인 중 서버 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.' },
      { status: 500 }
    );
  }
}
