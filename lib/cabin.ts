// CABIN 공용: 호선·화물창 표기와 특이사항 서버 호출
/** '8294(DF)'와 근무표의 '8294'를 같은 호선으로 봅니다. */
export const cabinShipKey = (category?: string | null) => /\d{4}/.exec(String(category || ''))?.[0] || String(category || '').trim() || '호선 미지정';

/** 화물창 여러 개는 'TK1, TK2'로 저장합니다. */
export const splitTanks = (value?: string | null) => String(value || '').split(',').map(tank => tank.trim()).filter(Boolean);
export const joinTanks = (tanks: string[]) => Array.from(new Set(tanks)).sort((a, b) => a.localeCompare(b, 'ko', { numeric: true })).join(', ');

/** 근무표와 겹쳐도 따로 보여줄 돌관 업무 */
export const RUSH_MARK = '[돌관] ';
export const isRush = (title?: string | null) => String(title || '').startsWith(RUSH_MARK.trim());

export type CabinNote = { id: string; work_date: string; ship: string; title: string | null; content: string; notified: boolean; author_id: string; author_name: string; created_at: string };

export async function callCabinNotes<T = { notes: CabinNote[] }>(action: 'mine' | 'list' | 'add' | 'delete', payload: Record<string, unknown> = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch('/api/cabin-notes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ ...payload, action }) });
  } catch {
    throw new Error('서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.');
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.success) throw new Error(result?.error || '서버에서 처리하지 못했습니다.');
  return result as T;
}
export const noteTime = (iso: string) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
