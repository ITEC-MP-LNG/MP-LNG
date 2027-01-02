// 근무표 공용 코드: 서버 호출, 휴대폰 저장(캐시), 오늘 근무 상태 판정, 엑셀 읽기
import { nextLogoutTime } from '@/lib/sessionTime';

// 근무표 내용 연결: CABIN 근무자·업무와 오늘 근무/휴무를 근무표에서 읽어 보여줍니다. (화면과 서버가 함께 씁니다)
export const SCHEDULE_ENABLED: boolean = true;
// 근무표 메뉴: 근무표 보기·올리기·수정·휴가 신청. Test는 true, 운영(main)은 근무표를 공개하기 전까지 false로 둡니다.
export const SCHEDULE_MENU_ENABLED: boolean = false;

export type LeaveKind = '연차' | '오전반차' | '오후반차' | '대휴' | '휴무' | '근무';
export type Leave = { date: string; kind: LeaveKind; status: 'approved' | 'pending' | 'rejected' };
export type Days = Record<string, string>;
export type ChartRow = { title: string; ships: string[]; tank: string; items: { from: number; to: number; text: string }[];
  /** 앱에서 고친 업무 내용: 날짜별로 그 호선의 업무 전체를 바꿔 씁니다. */
  fix?: Record<string, Job[]> };
export type Job = { tank: string; text: string };
export type MyMonth = {
  manager: boolean;
  months: string[];
  month: string;
  row: { name: string; team: string; days: Days; notes?: Days } | null;
  chart: ChartRow[];
  leaves: Leave[];
  off: string[];
  holidays?: string[];
  /** 회사 ERP 연차 신청서 주소 */
  erpUrl?: string | null;
};
export type ManageRow = { id: string; team: string; name: string; userId: string | null; days: Days; notes?: Days };
export type ManageMonth = {
  /** 업로드·수정·승인 권한. 없으면 보기와 다운로드만 됩니다. */
  manager: boolean;
  months: string[];
  month: string;
  info: { source: string; uploadedAt: string; updatedAt: string; uploadedBy: string | null } | null;
  chart: ChartRow[];
  rows: ManageRow[];
  leaves: (Leave & { userId: string })[];
  holidays?: string[];
  pending: { userId: string; date: string; kind: LeaveKind; name: string | null }[];
  /** 최근 7일 휴가 등록·취소 내역 (권한자만) */
  history?: { id: number; date: string; kind: LeaveKind; action: 'add' | 'cancel'; at: string; name: string | null }[];
  owner: boolean;
  managers: { id: string; owner: boolean; name: string | null }[];
  aliases: Record<string, string>;
};

export async function callScheduleApi<T = Record<string, unknown>>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
  if (!SCHEDULE_ENABLED) throw new Error('근무표는 아직 사용할 수 없습니다.');
  let response: Response;
  try {
    response = await fetch('/api/schedule', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ action, payload }),
    });
  } catch {
    throw new Error('서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.');
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.success) throw new Error(result?.error || '서버에서 처리하지 못했습니다.');
  return result as T;
}

// ── 날짜 ──
export const todayKey = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
export const dateKey = (month: string, day: number) => `${month}-${String(day).padStart(2, '0')}`;
export const daysInMonth = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
export const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
export const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
export const monthLabel = (month: string) => `${month.slice(0, 4)}년 ${Number(month.slice(5, 7))}월`;

// ── 근무 구분 ──
// 쉬는 날. 서버의 schedule_is_off와 같은 기준입니다.
const OFF_CODES = new Set(['휴무', '턴', '연차', '대휴', '병가', '예비군', '민방위', '퇴사']);
const KNOWN_CODES = new Set(['주간', '야간', '휴무', '턴', '연차', '대휴', '반차', '오전반차', '오후반차', '안전교육', '근무']);
export const isOffCode = (code: string) => OFF_CODES.has(code) || code.endsWith('휴가');
/** 업무를 배정할 수 없는 날: 쉬는 날과 교육·출장 (교육·출장은 근무일이지만 현장에 없음) */
export const isAwayCode = (code: string) => isOffCode(code) || /(교육|출장)$/.test(code);
export const cabinOf = (code: string) => {
  const m = /^S(\d{4}) (주간|야간|Day|Evening|Night)$/.exec(code);
  return m ? { ship: m[1], shift: m[2] } : null;
};
/** 2교대는 주간·야간, 3교대는 Day(A·1)·Evening(B·2)·Night(C·3) */
export const TWO_SHIFTS = ['주간', '야간'];
export const THREE_SHIFTS = ['Day', 'Evening', 'Night'];
export const isNightShift = (shift?: string) => shift === '야간' || shift === 'Night';
const isKnownCode = (code: string) => KNOWN_CODES.has(code) || isOffCode(code) || !!cabinOf(code)
  || /^(S\d{4}S\/T(주간|야간)|출창(도착|복귀)|야간공정|신체검사)$|(교육|출장|반차|건강검진)$/.test(code);
/** 화면 표시용: '턴'은 휴무로 보여줍니다. */
export const displayCode = (code: string) => (code === '턴' ? '휴무' : code);
/** 좁은 칸에서 줄이 나뉘도록 띄어 씁니다. 'S8209S/T주간' → '8209 S/T 주간' */
export const spacedCode = (code: string) => code.replace(/^S(\d{4})\s*(.+?)(주간|야간)$/, '$1 $2 $3');

/** 근무표를 바탕으로 본인이 정한 연차 등을 덮어쓴 그날의 근무 */
export function resolveDay(base: string | undefined, leave?: Leave, markedOff = false) {
  const code = base || '';
  if (leave?.status === 'approved') {
    if (leave.kind === '근무') return { code: isOffCode(code) || !code ? '근무' : code, base: code };
    return { code: leave.kind as string, base: code };
  }
  return { code: markedOff ? '휴무' : code, base: code };
}

/** 한 사람의 근무표 휴무 날짜 (근무표가 있는 달과, 날짜별 휴무·연차·대휴·반차) */
export type OffDays = { months: string[]; days: Record<string, string> };

/** 달력에 붙이는 승인 상태 */
export const leaveMark = (leave?: Leave) =>
  leave && leave.status !== 'approved' ? `${leave.kind.endsWith('반차') ? '반차' : leave.kind} ${leave.status === 'pending' ? '신청' : '반려'}` : undefined;

/** 회사 ERP에도 올려야 하는 휴가 (대휴는 앱에만 있음) */
export const isErpLeave = (kind?: string | null) => kind === '연차' || kind === '오전반차' || kind === '오후반차';

/** 토·일요일과 공휴일 */
export const isRestDay = (date: string, holidays?: string[]) => [0, 6].includes(weekdayOf(date)) || !!holidays?.includes(date);

/** restDay: 토·일·공휴일이면 true. CABIN이 아닌 근무를 연두색으로 표시합니다. */
export function codeStyle(code: string, restDay = false) {
  const cabin = cabinOf(code);
  if (cabin) return isNightShift(cabin.shift) ? 'bg-[#243B5A] text-white' : cabin.shift === 'Evening' ? 'bg-amber-700 text-white' : 'bg-blue-600 text-white';
  if (code === '턴') return 'bg-green-700 text-white';
  if (code === '연차' || code.endsWith('반차')) return 'bg-amber-100 text-amber-900';
  if (code === '대휴') return 'bg-violet-100 text-violet-900';
  if (code.endsWith('교육')) return 'bg-emerald-100 text-emerald-900';
  if (['병가', '예비군', '민방위'].includes(code) || code.endsWith('휴가')) return 'bg-rose-100 text-rose-900';
  if (isOffCode(code)) return 'bg-slate-200 text-slate-600';
  if (!code) return 'bg-white text-slate-300';
  if (restDay) return 'bg-lime-200 text-lime-950';
  if (code === '야간') return 'bg-[#243B5A] text-white';
  return 'bg-white text-[#1F2937]';
}

const fixedJobs = (chart: ChartRow[], ship: string, day: number) => chart.find((row) => row.fix && row.ships[0] === ship)?.fix?.[day];
/** 그날 그 호선의 공정(없으면 빈 목록 = 돌관 등). 앱에서 고친 날은 고친 내용 */
export function jobsOf(chart: ChartRow[], ship: string, day: number): Job[] {
  const fixed = fixedJobs(chart, ship, day);
  if (fixed) return fixed;
  return chart.filter((row) => row.ships.includes(ship)).flatMap((row) =>
    row.items
      .filter((item) => {
        const named = item.text.match(/S\d{4}/g);
        return item.from <= day && day <= item.to && (!named || named.includes(`S${ship}`));
      })
      .map((item) => ({ tank: row.tank, text: item.text })));
}

// ── 업무 > CABIN 화면 ──
export type CabinMonth = {
  manager: boolean;
  month: string;
  months: string[];
  chart: ChartRow[];
  crew: { day: number; code: string; name: string; half: string | null }[];
  /** 직원 아이디별 휴무·연차·대휴·반차·교육·출장 날짜. '근무'는 휴무일이지만 근무하기로 한 날 */
  rest?: Record<string, Record<string, string>>;
};
type Crew = { name: string; half: string | null }[];
/** three: 그날 3교대(Day·Evening·Night)로 편성된 호선 */
export type CabinShip = { ship: string; jobs: string[]; day: Crew; evening: Crew; night: Crew; three: boolean };
export const crewOf = (item: CabinShip) => [...item.day, ...item.evening, ...item.night];
export const shiftDate = (date: string, amount: number) => new Date(Date.parse(`${date}T00:00:00Z`) + amount * 86400_000).toISOString().slice(0, 10);

/** 그날의 호선별 인원과 공정. 같은 공정은 'TK1·TK2 PBGT'처럼 묶습니다. */
export function cabinDayOf(data: CabinMonth | undefined, date: string): CabinShip[] {
  if (!data || data.month !== date.slice(0, 7)) return [];
  const day = Number(date.slice(8));
  const ships = new Map<string, CabinShip>();
  const add = (ship: string) => {
    if (ships.has(ship)) return;
    const jobs = new Map<string, string[]>();
    jobsOf(data.chart, ship, day).forEach((job) => jobs.set(job.text, [...(jobs.get(job.text) || []), job.tank.replace(/^TK\s+(?=\d)/, 'TK')]));
    ships.set(ship, { ship, jobs: [...jobs].map(([text, tanks]) => `${tanks.filter(Boolean).join('·')} ${text}`.trim()), day: [], evening: [], night: [], three: false });
  };
  // 인원이 없어도 앱에서 업무를 넣은 호선은 보여줍니다.
  data.chart.forEach((row) => { if (row.fix?.[day]?.length) add(row.ships[0]); });
  data.crew.filter((item) => item.day === day).forEach((item) => {
    const cabin = cabinOf(item.code);
    if (!cabin) return;
    add(cabin.ship);
    const target = ships.get(cabin.ship)!;
    if (THREE_SHIFTS.includes(cabin.shift)) target.three = true;
    target[isNightShift(cabin.shift) ? 'night' : cabin.shift === 'Evening' ? 'evening' : 'day'].push({ name: item.name, half: item.half });
  });
  return [...ships.values()].sort((a, b) => a.ship.localeCompare(b.ship));
}

/** 오늘 근무표가 없으면 null (기존 방식대로 본인이 정한 상태를 씁니다) */
export function todayStatusOf(data: MyMonth | null): '근무중' | '휴무' | null {
  const today = todayKey();
  if (!data || data.month !== today.slice(0, 7)) return null;
  const leave = data.leaves.find((item) => item.date === today);
  const { code } = resolveDay(data.row?.days[String(Number(today.slice(8)))], leave, data.off.includes(today));
  return code ? (isOffCode(code) ? '휴무' : '근무중') : null;
}

// ── 본인 근무표 저장(캐시): 로그인 한 번에 한 번만 조회합니다. ──
const CACHE_KEY = 'work_schedule_me_v3';
type Cache = { userId: string; until: number; latest: string; months: Record<string, { at: number; data: MyMonth }> };

function readCache(userId: string): Cache | null {
  try {
    const cache = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null') as Cache | null;
    return cache && cache.userId === userId && cache.until > Date.now() ? cache : null;
  } catch {
    return null;
  }
}
export function clearMyScheduleCache() {
  try { localStorage.removeItem(CACHE_KEY); } catch { /* 저장소를 쓸 수 없는 환경 */ }
}
export function saveMyMonth(userId: string, data: MyMonth, isDefault = false) {
  try {
    const cache = readCache(userId) || { userId, until: nextLogoutTime(), latest: data.month, months: {} };
    if (isDefault) cache.latest = data.month;
    cache.months[data.month] = { at: Date.now(), data };
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch { /* 저장하지 못해도 화면은 그대로 씁니다. */ }
}
/** month를 비우면 이번 달(없으면 다음에 올라온 달). maxAge(ms)보다 오래된 저장본은 다시 받습니다. */
export async function loadMyMonth(userId: string, month?: string, maxAge = Infinity): Promise<MyMonth> {
  const cache = readCache(userId);
  const saved = cache?.months[month || cache.latest];
  // 근무표가 없던 때의 저장본은 화면을 열 때 다시 확인합니다. (그 사이에 업로드되었을 수 있음)
  const usable = saved && (maxAge === Infinity || saved.data.row);
  if (usable && Date.now() - saved.at < maxAge) return saved.data;
  const data = await callScheduleApi<MyMonth>('me', month ? { month } : {});
  saveMyMonth(userId, data, !month);
  return data;
}

// ── 엑셀 읽기 ──
export type ParsedRow = { team: string; name: string; days: Days; notes: Days };
export type ParsedSheet = { sheet: string; month: string; rows: ParsedRow[]; chart: ChartRow[]; unknown: { name: string; day: number; code: string }[] };

const oneLine = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();
/** 세로로 한 글자씩 적은 공정("호\n선\n이\n동\n2A1")은 붙여서 '호선이동 2A1'로 읽습니다. */
const jobText = (v: unknown) => oneLine(v).replace(/(?<=^|\s)([가-힣](?: [가-힣](?=\s|$)){2,})/g, (m) => m.replace(/ /g, ''));
export function normalizeCode(v: unknown) {
  const text = String(v ?? '').replace(/\s+/g, '');
  // 예전 시트는 'S8204 캐빈 야간'으로 적혀 있습니다.
  const cabin = /^S?(\d{4})(?:캐빈)?(주간|야간)$/.exec(text);
  if (cabin) return `S${cabin[1]} ${cabin[2]}`;
  // 3교대: 'S8209 A', '8209 2', 'S8209 C조', 'S8209 캐빈 Day', 'S8209 3교대조' 등. 호선 번호와 붙은 숫자('82091')는 S가 있을 때만 읽습니다.
  const three = /^(S?)(\d{4})(\s*)(?:캐빈|CABIN)?[\s\-_/(]*(A|B|C|1|2|3|DAY|EVENING|NIGHT)\s*(?:조|반|교대|근무)?\)?$/i.exec(String(v ?? '').trim());
  if (three && (three[1] || three[3] || !/\d/.test(three[4]))) {
    return `S${three[2]} ${THREE_SHIFTS[{ A: 0, 1: 0, DAY: 0, B: 1, 2: 1, EVENING: 1, C: 2, 3: 2, NIGHT: 2 }[three[4].toUpperCase()]!]}`;
  }
  return text.slice(0, 30);
}
/** 세로로 한 글자씩 적은 팀 이름("사\n무\n실\n\n관리팀")을 이어 붙입니다. */
const teamName = (v: unknown) => !/\n/.test(String(v ?? '')) ? oneLine(v) : String(v ?? '').split(/\n\s*\n/).map((part) => part.replace(/\s+/g, '')).filter(Boolean).join(' ');

/** 'YYYY-MM-DD ~' 기간이 적힌 시트만 근무표로 읽습니다. */
export async function parseScheduleFile(file: ArrayBuffer): Promise<ParsedSheet[]> {
  const loaded = await import('xlsx-js-style');
  const XLSX = (loaded as unknown as { default?: typeof loaded }).default?.read ? (loaded as unknown as { default: typeof loaded }).default : loaded;
  const book = XLSX.read(file, { type: 'array' });
  const result: ParsedSheet[] = [];
  for (const sheet of book.SheetNames) {
    const ws = book.Sheets[sheet];
    if (!ws?.['!ref']) continue;
    const last = XLSX.utils.decode_range(ws['!ref']).e.r;
    const merges = ws['!merges'] || [];
    const mergeAt = (r: number, c: number) => merges.find((m) => m.s.r <= r && r <= m.e.r && m.s.c <= c && c <= m.e.c);
    const raw = (r: number, c: number) => ws[XLSX.utils.encode_cell({ r, c })]?.v as unknown;
    const top = (r: number, c: number) => { const m = mergeAt(r, c); return m ? raw(m.s.r, m.s.c) : raw(r, c); };

    let month = '';
    const parsed: ParsedSheet = { sheet, month, rows: [], chart: [], unknown: [] };
    for (let r = 0; r <= last; r++) {
      const period = /^\s*(\d{4})-(\d{2})-\d{2}\s*~/.exec(String(raw(r, 3) ?? ''));
      if (period) { month = month || `${period[1]}-${period[2]}`; continue; }
      if (!month) continue;
      const total = daysInMonth(month);
      const group = String(top(r, 0) ?? '');
      const ships = group.match(/S\d{4}/g);
      if (ships) {
        const items: ChartRow['items'] = [];
        for (let day = 1; day <= total; day++) {
          const text = jobText(raw(r, day + 2));
          const merge = mergeAt(r, day + 2);
          // 여러 줄에 걸친 공정은 첫 줄에만 값이 있으므로 아래 줄에도 넣어 줍니다.
          const shared = !text && merge && merge.s.r < r && merge.s.c === day + 2 ? jobText(raw(merge.s.r, merge.s.c)) : '';
          if (text || shared) items.push({ from: day, to: Math.min(total, merge ? merge.e.c - 2 : day), text: text || shared });
        }
        parsed.chart.push({ title: oneLine(group), ships: ships.map((s) => s.slice(1)), tank: oneLine(raw(r, 1)), items });
        continue;
      }
      const name = String(raw(r, 2) ?? '').replace(/\s+/g, '');
      if (!group || !name || !Number.isInteger(Number(raw(r, 1))) || raw(r, 1) == null || raw(r, 1) === '') continue;
      const days: Days = {};
      const notes: Days = {};
      for (let day = 1; day <= total; day++) {
        // 칸에 달린 엑셀 메모는 비고로 넣습니다.
        const memo = (ws[XLSX.utils.encode_cell({ r, c: day + 2 })]?.c as { t?: string }[] | undefined)?.map((item) => item.t || '').join(' ').trim();
        if (memo) notes[day] = memo.slice(0, 200);
        const code = normalizeCode(raw(r, day + 2));
        if (!code) continue;
        days[day] = code;
        if (!isKnownCode(code)) parsed.unknown.push({ name, day, code });
      }
      parsed.rows.push({ team: teamName(group), name, days, notes });
    }
    if (month && parsed.rows.length) result.push({ ...parsed, month });
  }
  // 같은 달이 두 시트에 있으면 'N월' 시트를 씁니다. ('출장자' 같은 시트는 근무표가 아님)
  const isMonthSheet = (item: ParsedSheet) => new RegExp(`(^|\\D)0?${Number(item.month.slice(5))}\\s*월`).test(item.sheet);
  return result
    .filter((item) => !result.some((other) => other !== item && other.month === item.month
      && (isMonthSheet(other) && !isMonthSheet(item) || isMonthSheet(other) === isMonthSheet(item) && result.indexOf(other) > result.indexOf(item))))
    .sort((a, b) => a.month.localeCompare(b.month));
}

/** 연차·반차·대휴를 정할 수 있는 달: 이번 달과 다음 달 (서버에서도 같은 기준으로 확인) */
export const isLeaveMonth = (month: string) => {
  const now = todayKey().slice(0, 7);
  return month === now || month === shiftDate(`${now}-01`, 32).slice(0, 7);
};

// ── 이름 → 계정 연결 ──
export type AppPerson = { id: string; name: string; admin?: boolean; retired?: boolean };
export type MatchRow = { userId: string | null; mustChoose: boolean; candidates: AppPerson[] };
export function matchPeople(rows: ParsedRow[], people: AppPerson[], aliases: Record<string, string>): MatchRow[] {
  const norm = (v: string) => v.replace(/\s+/g, '').toLowerCase();
  const byName = (name: string) => people.filter((person) => norm(person.name) === norm(name));
  return rows.map((row) => {
    const sameInSheet = rows.filter((other) => norm(other.name) === norm(row.name)).length;
    const alias = aliases[row.name];
    if (sameInSheet === 1 && alias && people.some((person) => person.id === alias)) return { userId: alias, mustChoose: false, candidates: [] };
    const exact = byName(row.name);
    if (sameInSheet === 1 && exact.length === 1) return { userId: exact[0].id, mustChoose: false, candidates: [] };
    if (exact.length) return { userId: null, mustChoose: true, candidates: exact };
    // '김OOA', '김OOB'처럼 뒤에 글자를 붙인 동명이인
    const base = /[A-Za-z]$/.test(row.name) ? byName(row.name.slice(0, -1)) : [];
    return { userId: null, mustChoose: base.length > 0, candidates: base };
  });
}
