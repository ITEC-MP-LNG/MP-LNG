import { NextRequest, NextResponse } from 'next/server';
import { AUTH_COOKIE_NAME, getSupabaseAdmin, verifySessionToken } from '@/lib/authSecurity';

export const runtime = 'nodejs';

// 기숙사 현황 삭제는 관리자만 가능합니다.
// DB에서 공개 키(anon/authenticated)의 삭제 권한을 제거했으므로 이 API로만 삭제할 수 있습니다.
export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
    const session = token ? verifySessionToken(token) : null;
    if (!session) {
      return NextResponse.json({ success: false, error: '로그인이 만료되었습니다. 다시 로그인해 주세요.' }, { status: 401 });
    }

    const body = await request.json().catch(() => null);
    const ids: string[] = Array.isArray(body?.ids)
      ? Array.from(new Set<string>(body.ids.map((id: unknown) => String(id ?? '').trim()).filter(Boolean)))
      : [];
    if (ids.length === 0 || ids.length > 500) {
      return NextResponse.json({ success: false, error: '삭제할 현황을 확인해 주세요.' }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();
    const { data: user, error: userError } = await supabase
      .from('app_users')
      .select('id, role, department, is_suspended')
      .eq('id', session.sub)
      .maybeSingle();

    const role = String(user?.role || '').trim().toUpperCase();
    if (userError || !user || user.is_suspended || user.department === '퇴사자' || !['ADMIN', 'SUPER_ADMIN'].includes(role)) {
      return NextResponse.json({ success: false, error: '관리자만 삭제할 수 있습니다.' }, { status: 403 });
    }

    const { data, error } = await supabase.from('dormitory_records').delete().in('id', ids).select('id');
    if (error) {
      console.error('기숙사 현황 삭제 오류:', error.message);
      return NextResponse.json({ success: false, error: '기숙사 현황을 삭제하지 못했습니다.' }, { status: 500 });
    }

    return NextResponse.json({ success: true, deletedIds: (data || []).map((row) => String(row.id)) });
  } catch (error) {
    console.error('기숙사 현황 삭제 API 오류:', error instanceof Error ? error.message : 'unknown');
    return NextResponse.json({ success: false, error: '삭제 중 서버 오류가 발생했습니다.' }, { status: 500 });
  }
}
