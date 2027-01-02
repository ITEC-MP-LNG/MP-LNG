// 교정 갔다가 다른 자재로 바뀌어 온 경우, 옛 자재는 이력 조회를 위해 지우지 않고 표시만 남깁니다.
// 교정일 칸(sub_equipment)은 '교정일 | 차기교정일 | 교체됨' 순서로 씁니다.
export const REPLACED_MARK = '교체됨';

type Row = { type?: string; sub_equipment?: string | null };

export const isReplacedItem = (item: Row) =>
  item.type === '고정' && String(item.sub_equipment || '').split('|').slice(2).some(part => part.trim() === REPLACED_MARK);

/** 교정일 칸에 '교체됨' 표시를 붙입니다. 날짜는 그대로 둡니다. */
export const markReplaced = (subEquipment: string | null | undefined) => {
  const [cal = '', next = ''] = String(subEquipment || '').split('|').map(part => part.trim());
  return `${cal} | ${next} | ${REPLACED_MARK}`;
};

/** 시리얼 비교용: 띄어쓰기와 대소문자를 무시합니다. */
export const serialKey = (value: unknown) => String(value || '').replace(/\s/g, '').toUpperCase();

/** 1년 뒤 날짜. 2월 29일은 다음 해 2월 28일로 맞춥니다. */
export const nextYear = (date: string) => {
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return '';
  const last = new Date(y + 1, m, 0).getDate();
  return `${y + 1}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
};
