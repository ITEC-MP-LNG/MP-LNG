// Status > Leak 현황 공용 타입·도우미 (화면/서버 공용, 브라우저 전용 코드 없음)

export type LeakTank = 'TK1' | 'TK2' | 'TK3' | 'TK4' | 'DF';
export type LeakMapId = 'TK1' | 'TK2-4' | 'DF';
export type LeakPhotoSlot = 'location' | 'reaction' | 'defect';
export type LeakShipKind = 'LNG' | 'DF-NH3' | 'DF-HE';

export type LeakPhoto = { slot: LeakPhotoSlot; path: string; w?: number; h?: number };

export type LeakRecord = {
  id: string;
  ship_no: string;
  tank: LeakTank;
  level: string;
  wall: string;
  welding: string;
  defect: string;
  leak_value: string;
  note: string;
  official: boolean;
  map_x: number | null;
  map_y: number | null;
  photos: LeakPhoto[];
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
};

export const LEAK_TANKS: LeakTank[] = ['TK1', 'TK2', 'TK3', 'TK4', 'DF'];
export const LEAK_SLOTS: LeakPhotoSlot[] = ['location', 'reaction', 'defect'];
export const LEAK_SLOT_LABEL: Record<LeakPhotoSlot, string> = { location: '위치', reaction: '반응', defect: '결함' };

// public/leak/maps/*.svg 의 도면 크기 (엑셀 도형을 변환한 것, 좌표 단위 pt)
export const LEAK_MAPS: Record<LeakMapId, { width: number; height: number; label: string }> = {
  TK1: { width: 1094.9, height: 629.7, label: 'TK1' },
  'TK2-4': { width: 1265.3, height: 735.5, label: 'TK2~4' },
  DF: { width: 1252.0, height: 685.6, label: 'DF He' },
};

export const mapOfTank = (tank: LeakTank): LeakMapId => (tank === 'TK1' ? 'TK1' : tank === 'DF' ? 'DF' : 'TK2-4');

// 도면이 있는 구분인지 (DF NH3 도면은 아직 없음 — 생기면 여기와 LEAK_MAPS에 추가)
export const hasLeakMap = (kind: LeakShipKind) => kind !== 'DF-NH3';

// 칩 목록: 기본값 + 이미 등록된 값(직접 입력해 저장한 값이 다음부터 칩으로 나옴)
export function mergeOptions(defaults: string[], used: string[]): string[] {
  const out = [...defaults];
  for (const v of used) {
    const t = v.trim();
    if (t && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out;
}

// 호선 등록의 '선종 및 프로젝트명'으로 구분: 'DF ...(He)' → DF He, 'DF ...' → DF NH3, 그 외 → LNG(TK1~4)
export function shipKindOf(shipName: string | null | undefined): LeakShipKind {
  const s = String(shipName || '').toUpperCase();
  if (!/\bDF\b/.test(s)) return 'LNG';
  return /\(HE\)|\bHE\b/.test(s) ? 'DF-HE' : 'DF-NH3';
}

export const SHIP_KIND_LABEL: Record<LeakShipKind, string> = { LNG: 'LNG', 'DF-NH3': 'DF NH3', 'DF-HE': 'DF He' };

export const STATIC_PREFIX = 'static:';
export const LEAK_BUCKET = 'leak-photos';

export function leakPhotoUrl(path: string, supabaseUrl?: string): string {
  if (path.startsWith(STATIC_PREFIX)) return `/leak/photos/${path.slice(STATIC_PREFIX.length)}`;
  const base = (supabaseUrl || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
  return `${base}/storage/v1/object/public/${LEAK_BUCKET}/${path
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;
}

export const WELDING_OPTIONS = ['S/C', 'L/C', 'Angle', 'Flat', 'DOG LEG', 'S/C(A)'];
export const DEFECT_OPTIONS = ['Crack', 'Pin-hole', 'L/F'];
export const WALL_OPTIONS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'J', 'K', 'L'];
