import { NextRequest, NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AUTH_COOKIE_NAME,
  generateTemporaryPassword,
  getSupabaseAdmin,
  hashPassword,
  verifySessionToken,
} from '@/lib/authSecurity';

export const runtime = 'nodejs';

// 직원 정보(app_users) 등록·수정·삭제는 모두 이 API에서 로그인 세션을 확인한 뒤 처리합니다.
// 본인이 바꿀 수 있는 항목. 권한(role)·계정 정지·사번·비밀번호 관련 항목은 넣지 마세요.
const SELF_FIELDS = new Set([
  'name', 'email', 'department', 'position', 'job_title', 'work_status', 'field', 'phone', 'address',
  'experience', 'internal_certificates', 'national_certificates', 'national_cert_details',
  'yard_cert_details', 'ndt_certificates', 'join_date', 'career_start_date', 'birth_date', 'photo_url',
]);
const ADMIN_ONLY_FIELDS = new Set(['id', 'role', 'is_suspended']);
const ROLES = new Set(['USER', 'TEAM_LEADER', 'ADMIN', 'SUPER_ADMIN', 'WORK_ADMIN']);

const fail = (error: string, status: number) => NextResponse.json({ success: false, error }, { status });

type Actor = { id: string; isAdmin: boolean };

async function getActor(request: NextRequest, supabase: SupabaseClient): Promise<Actor | null> {
  const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
  const session = token ? verifySessionToken(token) : null;
  if (!session) return null;
  const { data, error } = await supabase
    .from('app_users')
    .select('id, role, department, is_suspended')
    .eq('id', session.sub)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data || data.is_suspended || data.department === '퇴사자') return null;
  return { id: String(data.id), isAdmin: ['ADMIN', 'SUPER_ADMIN'].includes(String(data.role || '').trim().toUpperCase()) };
}

// 허용된 항목만 골라냅니다. 허용되지 않은 항목이 있으면 조용히 버리지 않고 오류로 알립니다.
function pickFields(input: unknown, isAdmin: boolean): { fields: Record<string, unknown>; error?: string } {
  const fields: Record<string, unknown> = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { fields, error: '저장할 내용이 올바르지 않습니다.' };
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!SELF_FIELDS.has(key) && !(isAdmin && ADMIN_ONLY_FIELDS.has(key))) {
      return { fields, error: '변경할 권한이 없는 항목이 포함되어 있습니다.' };
    }
    fields[key] = value;
  }
  if ('id' in fields) {
    fields.id = String(fields.id ?? '').trim();
    if (!fields.id) return { fields, error: '아이디를 입력해 주세요.' };
  }
  if ('role' in fields) {
    fields.role = String(fields.role ?? '').trim().toUpperCase();
    if (!ROLES.has(fields.role as string)) return { fields, error: '권한 값이 올바르지 않습니다.' };
  }
  if ('is_suspended' in fields && typeof fields.is_suspended !== 'boolean') {
    return { fields, error: '계정 정지 값이 올바르지 않습니다.' };
  }
  return { fields };
}

export async function POST(request: NextRequest) {
  try {
    const supabase = getSupabaseAdmin();
    const actor = await getActor(request, supabase);
    if (!actor) return fail('로그인이 만료되었습니다. 다시 로그인해 주세요.', 401);

    const body = await request.json().catch(() => null);
    const action = String(body?.action || '');

    if (action === 'update') {
      const targetId = String(body?.id || '').trim();
      if (!targetId) return fail('대상 직원 아이디가 필요합니다.', 400);
      if (!actor.isAdmin && targetId !== actor.id) return fail('본인 정보만 수정할 수 있습니다.', 403);
      const { fields, error } = pickFields(body?.changes, actor.isAdmin);
      if (error) return fail(error, 403);
      if (Object.keys(fields).length === 0) return fail('변경할 내용이 없습니다.', 400);

      const { data, error: updateError } = await supabase
        .from('app_users').update(fields).eq('id', targetId).select('id').maybeSingle();
      if (updateError) {
        console.error('직원 정보 수정 오류:', updateError.message);
        return fail(updateError.code === '23505' ? '이미 사용 중인 아이디입니다.' : '직원 정보를 저장하지 못했습니다.', 500);
      }
      if (!data) return fail('대상 직원을 찾을 수 없습니다.', 404);
      return NextResponse.json({ success: true });
    }

    // 아래 작업은 관리자만 가능합니다.
    if (!actor.isAdmin) return fail('관리자만 처리할 수 있습니다.', 403);

    if (action === 'create') {
      const { fields, error } = pickFields(body?.user, true);
      if (error) return fail(error, 400);
      if (!fields.id || !String(fields.name || '').trim()) return fail('아이디와 이름을 입력해 주세요.', 400);
      // 생년월일을 초기 비밀번호로 저장하지 않고, 바로 임시 비밀번호를 만들어 해시만 저장합니다.
      const temporaryPassword = generateTemporaryPassword();
      const { error: insertError } = await supabase.from('app_users').insert([{
        ...fields,
        role: fields.role || 'USER',
        password_hash: await hashPassword(temporaryPassword),
        must_change_password: true,
        password_migrated_at: new Date().toISOString(),
      }]);
      if (insertError) {
        console.error('직원 등록 오류:', insertError.message);
        return fail(insertError.code === '23505' ? '이미 등록된 아이디입니다.' : '직원을 등록하지 못했습니다.', 500);
      }
      return NextResponse.json({ success: true, temporaryPassword });
    }

    if (action === 'delete') {
      const targetId = String(body?.id || '').trim();
      if (!targetId) return fail('대상 직원 아이디가 필요합니다.', 400);
      if (targetId === actor.id) return fail('현재 로그인한 본인 계정은 삭제할 수 없습니다.', 400);
      const { data, error } = await supabase.from('app_users').delete().eq('id', targetId).select('id').maybeSingle();
      if (error) {
        console.error('직원 삭제 오류:', error.message);
        return fail('직원을 삭제하지 못했습니다.', 500);
      }
      if (!data) return fail('대상 직원을 찾을 수 없습니다.', 404);
      return NextResponse.json({ success: true });
    }

    if (action === 'set-department') {
      const ids: string[] = Array.isArray(body?.ids)
        ? Array.from(new Set<string>(body.ids.map((id: unknown) => String(id ?? '').trim()).filter(Boolean)))
        : [];
      if (ids.length === 0 || ids.length > 500) return fail('대상 직원을 확인해 주세요.', 400);
      const department = body?.department === null ? null : String(body?.department || '').trim();
      if (department === '') return fail('파트명을 입력해 주세요.', 400);
      const { error } = await supabase.from('app_users').update({ department }).in('id', ids);
      if (error) {
        console.error('파트 변경 오류:', error.message);
        return fail('파트를 변경하지 못했습니다.', 500);
      }
      return NextResponse.json({ success: true });
    }

    return fail('지원하지 않는 요청입니다.', 400);
  } catch (error) {
    console.error('직원 정보 API 오류:', error instanceof Error ? error.message : 'unknown');
    return fail('직원 정보 처리 중 서버 오류가 발생했습니다.', 500);
  }
}
