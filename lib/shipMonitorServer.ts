import type { NextRequest } from 'next/server';
import { AUTH_COOKIE_NAME, getSupabaseAdmin, verifySessionToken } from '@/lib/authSecurity';

/** 로그인한 재직자만 통과합니다. 없으면 null */
export async function monitorUser(request: NextRequest) {
  const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
  const session = token ? verifySessionToken(token) : null;
  if (!session) return null;
  const db = getSupabaseAdmin();
  const { data, error } = await db.from('app_users').select('id, name, role, is_retired, is_suspended, department').eq('id', session.sub).maybeSingle();
  if (error) throw error;
  if (!data || data.is_retired === true || data.is_suspended === true || data.department === '퇴사자') return null;
  const role = String(data.role || '').trim().toUpperCase();
  return { db, id: String(data.id), name: String(data.name || ''), isAdmin: role === 'ADMIN' || role === 'SUPER_ADMIN' };
}
