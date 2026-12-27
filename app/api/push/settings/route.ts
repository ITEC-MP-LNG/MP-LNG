
import { AUTH_COOKIE_NAME, verifySessionToken, type SessionPayload } from '@/lib/authSecurity';
import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';

export const runtime = 'nodejs';

// 로그인 및 관리자 권한 확인

type AdminAuthResult =
  | { session: SessionPayload }
  | { error: string; status: number };

async function verifyAdmin(
  request: NextRequest
): Promise<AdminAuthResult> {
  console.log(
    '[Push Settings] Cookie names:',
    request.cookies.getAll().map(cookie => cookie.name)
  );

  const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;

  console.log('[Push Settings] Token exists:', Boolean(token));

  if (!token) {
    return { error: '로그인이 필요합니다.', status: 401 };
  }

  const session = verifySessionToken(token);

  if (!session) {
    return { error: '로그인 세션이 만료되었습니다.', status: 401 };
  }

  const { data: user, error } = await supabaseAdmin
    .from('app_users')
    .select('role')
    .eq('id', session.sub)
    .maybeSingle();

  if (error) throw error;

  if (!user || String(user.role || '').trim().toUpperCase() !== 'ADMIN') {
    return { error: '관리자 권한이 필요합니다.', status: 403 };
  }

  return { session };
}

// 설정 불러오기
export async function GET(request: NextRequest) {
  try {
    const auth = await verifyAdmin(request);

    if ('error' in auth) {
      return NextResponse.json(
        { success: false, error: auth.error },
        { status: auth.status }
      );
    }

    const { data, error } = await supabaseAdmin
      .from('push_notification_settings')
      .select('enabled, send_time, timezone, notification_title, notification_body')
      .eq('id', 1)
      .maybeSingle();

    if (error) throw error;

  
    return NextResponse.json({
      success: true,
      settings: data,
    });
  } catch (error) {
    console.error('[Push Settings GET]', error);

    return NextResponse.json(
      { success: false, error: '푸시 알림 설정을 불러오지 못했습니다.' },
      { status: 500 }
    );
  }
}
// 설정 저장하기
export async function POST(request: NextRequest) {
  try {
    const auth = await verifyAdmin(request);

    if ('error' in auth) {
      return NextResponse.json(
        { success: false, error: auth.error },
        { status: auth.status }
      );
    }

    const body = await request.json();

    const {
      enabled,
      send_time,
      notification_title,
      notification_body,
    } = body;

    if (typeof enabled !== 'boolean') {
      return NextResponse.json(
        { success: false, error: '자동 발송 설정값이 올바르지 않습니다.' },
        { status: 400 }
      );
    }

    if (
      typeof send_time !== 'string' ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(send_time)
    ) {
      return NextResponse.json(
        { success: false, error: '발송 시간이 올바르지 않습니다.' },
        { status: 400 }
      );
    }

    if (
      typeof notification_title !== 'string' ||
      !notification_title.trim() ||
      notification_title.length > 100
    ) {
      return NextResponse.json(
        { success: false, error: '알림 제목은 1~100자로 입력해 주세요.' },
        { status: 400 }
      );
    }

    if (
      typeof notification_body !== 'string' ||
      !notification_body.trim() ||
      notification_body.length > 300
    ) {
      return NextResponse.json(
        { success: false, error: '알림 내용은 1~300자로 입력해 주세요.' },
        { status: 400 }
      );
    }

    const { data, error } = await supabaseAdmin
      .from('push_notification_settings')
      .update({
        enabled,
        send_time,
        notification_title: notification_title.trim(),
        notification_body: notification_body.trim(),
        updated_at: new Date().toISOString(),
        updated_by: auth.session.sub,
      })
      .eq('id', 1)
      .select('enabled, send_time, timezone, notification_title, notification_body')
      .single();

    if (error) throw error;

    return NextResponse.json({
      success: true,
      message: '푸시 알림 설정이 저장되었습니다.',
      settings: data,
    });
  } catch (error) {
    console.error('[Push Settings POST]', error);

    return NextResponse.json(
      { success: false, error: '푸시 알림 설정 저장에 실패했습니다.' },
      { status: 500 }
    );
  }
}
