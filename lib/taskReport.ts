// 일일업무 '진행 안 됨' 표시. 새 DB 칸을 만들지 않고 비고 첫 줄에 적어 두므로, 다른 화면에서도 그대로 읽힙니다.
// 예) [진행 안 됨: 앞 공정 대기 · 14:05 홍길동]
export const BLOCK_REASONS = ['앞 공정 대기', '자재·장비 부족', '일정 변경', '기타'];
const LINE = /^\[진행 안 됨: (.+?) · (\d{2}:\d{2}) ([^\]]+)\]\n?/;
const clean = (value: string) => value.replace(/[[\]\n\r]/g, ' ').replace(/\s+/g, ' ').replaceAll(' · ', ', ').trim();

export const splitBlock = (remarks?: string | null) => {
  const text = String(remarks || '');
  const match = LINE.exec(text);
  return { line: match?.[0].trim() || '', reason: match?.[1] || '', time: match?.[2] || '', by: match?.[3] || '', rest: match ? text.slice(match[0].length) : text };
};
export const joinBlock = (line: string, rest: string) => [line, rest].filter(Boolean).join('\n');

export const addBlock = (remarks: string | null | undefined, reason: string, detail: string, name: string) => {
  const note = clean(detail).slice(0, 60);
  const time = new Date(Date.now() + 9 * 3600_000).toISOString().slice(11, 16);
  return joinBlock(`[진행 안 됨: ${clean(reason)}${note ? ` (${note})` : ''} · ${time} ${clean(name) || '작업자'}]`, splitBlock(remarks).rest);
};

/** 비고는 업무마다 하나라서 여러 명이 함께 씁니다. 내가 열어 둔 사이 동료가 바꿨으면 어느 쪽도 지우지 않고 합칩니다.
 *  base: 창을 열 때의 비고, latest: 지금 저장된 비고, mine: 내가 저장하려는 비고 */
export const mergeRemarks = (base: string, latest: string, mine: string) => {
  if (latest === base || latest === mine) return mine;
  if (mine === base) return latest;
  const added = base && mine.startsWith(base) ? mine.slice(base.length).trim() : mine.trim();
  return [latest.trimEnd(), added].filter(Boolean).join('\n');
};

type Row = { status?: string; remarks?: string | null };
/** 지금 '진행 안 됨' 상태면 이유를 돌려줍니다. 완료하거나 진행중으로 바꾸면 기록만 남습니다. */
export const blockReasonOf = (task: Row) => (!task.status || task.status === 'PENDING' ? splitBlock(task.remarks).reason : '');

export type TaskReport = 'DONE' | 'BLOCKED' | 'NONE';
export const reportOf = (task: Row): TaskReport => (task.status === 'COMPLETED' ? 'DONE' : blockReasonOf(task) ? 'BLOCKED' : 'NONE');
