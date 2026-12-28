'use client';

// 근무표 달력 (본인 근무표와 담당자 수정 화면에서 함께 사용)
import { cabinOf, codeStyle, dateKey, daysInMonth, displayCode, isRestDay, spacedCode, todayKey, WEEKDAYS, weekdayOf } from '@/lib/workSchedule';

export type DayCell = { code: string; mark?: string; note?: string };

/** 이 달의 비고 목록 */
export function NoteList({ month, cells }: { month: string; cells: Record<number, DayCell> }) {
  const days = Object.keys(cells).map(Number).filter((day) => cells[day].note);
  if (!days.length) return null;
  return (
    <ul aria-label="비고 목록" className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-[#1F2937]">
      {days.map((day) => <li key={day} className="break-words"><b>{day}일({WEEKDAYS[weekdayOf(dateKey(month, day))]}) {displayCode(cells[day].code)}</b> · {cells[day].note}</li>)}
    </ul>
  );
}

export default function MonthGrid({ month, cells, selected, onSelect, holidays }: {
  month: string;
  cells: Record<number, DayCell>;
  selected: Set<number>;
  onSelect: (day: number) => void;
  holidays?: string[];
}) {
  const today = todayKey();
  return (
    <div>
      <div className="sticky -top-3 z-10 grid grid-cols-7 bg-white text-center text-[11px] font-bold">
        {WEEKDAYS.map((name, i) => <div key={name} className={`py-1 ${i === 0 ? 'text-rose-600' : i === 6 ? 'text-blue-600' : 'text-[#64748B]'}`}>{name}</div>)}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {Array.from({ length: weekdayOf(dateKey(month, 1)) }, (_, i) => <div key={`blank-${i}`} />)}
        {Array.from({ length: daysInMonth(month) }, (_, i) => {
          const day = i + 1;
          const date = dateKey(month, day);
          const week = weekdayOf(date);
          const cell = cells[day] || { code: '' };
          const cabin = cabinOf(cell.code);
          const on = selected.has(day);
          return (
            <button
              key={day}
              type="button"
              onClick={() => onSelect(day)}
              aria-pressed={on}
              aria-label={`${day}일 ${displayCode(cell.code) || '근무 없음'}${cell.mark ? ` ${cell.mark}` : ''}${cell.note ? ` 비고 ${cell.note}` : ''}`}
              className={`flex min-h-14 flex-col items-center gap-0.5 rounded-lg border p-1 transition ${on ? 'border-[#243B5A] bg-[#243B5A]/5 ring-2 ring-[#243B5A]' : 'border-[#E2E5E9] bg-white'}`}
            >
              <span className={`flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[11px] font-bold ${date === today ? 'bg-rose-600 text-white' : week === 0 || holidays?.includes(date) ? 'text-rose-600' : week === 6 ? 'text-blue-600' : 'text-[#1F2937]'}`}>{day}</span>
              <span className={`w-full break-keep [overflow-wrap:anywhere] rounded px-0.5 py-0.5 text-center text-[10px] font-bold leading-tight ${codeStyle(cell.code, isRestDay(date, holidays))}`}>
                {cabin ? <>{cabin.ship}<br />{cabin.shift}</> : cell.code.length === 4 ? <>{cell.code.slice(0, 2)}<br />{cell.code.slice(2)}</> : spacedCode(displayCode(cell.code)) || '-'}
              </span>
              {cell.note && <span className="rounded bg-amber-300 px-1 text-[9px] font-bold leading-tight text-amber-950">비고</span>}
              {cell.mark && <span className="text-[9px] font-bold leading-none text-violet-700">{cell.mark}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
