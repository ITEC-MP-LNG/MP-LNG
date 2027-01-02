// 직원 정보(app_users) 변경은 서버(/api/hr/users)에서 권한을 확인한 뒤 처리합니다.
// 브라우저에서 supabase로 app_users를 직접 수정하지 마세요. (DB에서 차단됨)
export type HrPrivateInfo = { id: string; age: number | null; birth_date?: string | null; address?: string | null };

export type LoginStat = { id: string; name: string; department: string | null; role: string | null; login_count: number | null; last_login_at: string | null };

type HrUsersRequest =
  | { action: 'login-stats' }
  | { action: 'private-info' }
  | { action: 'update'; id: string; changes: Record<string, unknown> }
  | { action: 'create'; user: Record<string, unknown> }
  | { action: 'delete'; id: string }
  | { action: 'set-department'; ids: string[]; department: string | null };

export async function callHrUsersApi(payload: HrUsersRequest): Promise<{ temporaryPassword?: string; rows?: HrPrivateInfo[]; loginStats?: LoginStat[] }> {
  const response = await fetch('/api/hr/users', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(payload),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.success) throw new Error(result?.error || '서버에서 처리하지 못했습니다.');
  return result;
}
