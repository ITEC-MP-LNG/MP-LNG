'use client';

// 호선별 근무자 검색 결과: 올라온 모든 달에서 그 호선 근무가 시작된 날부터 끝나는 날까지 보여줍니다.
import { useEffect, useState } from 'react';
import { callScheduleApi, codeStyle, shiftDate, THREE_SHIFTS, todayKey, TWO_SHIFTS, WEEKDAYS, weekdayOf } from '@/lib/workSchedule';

type Crew = { date: string; shift: string; name: string; half: string | null };
const SHIFTS = [...TWO_SHIFTS, ...THREE_SHIFTS];
const short = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`;
const withDay = (date: string) => `${short(date)}(${WEEKDAYS[weekdayOf(date)]})`;
const range = (items: Crew[]) => (items[0].date === items[items.length - 1].date ? withDay(items[0].date) : `${withDay(items[0].date)} ~ ${withDay(items[items.length - 1].date)}`);
/** 이어지는 근무로 보는 간격. 5일 이상 비면 다른 작업으로 나눕니다. */
const GAP = 5;

/** version이 바뀌면(근무표를 고치거나 새로고침하면) 다시 찾습니다. */
export default function ShipCrew({ ship, shift, version }: { ship: string; shift?: string; version: unknown }) {
  const [crew, setCrew] = useState<Crew[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    callScheduleApi<{ crew: Crew[] }>('ship', { ship })
      .then((result) => { if (live) { setCrew(result.crew); setError(''); } })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : '근무자를 찾지 못했습니다.'); });
    return () => { live = false; };
  }, [ship, version]);

  const box = 'rounded-xl border border-[#E2E5E9] bg-white shadow-xs';
  if (error) return <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700">{error}</div>;
  if (!crew) return <div className={`${box} py-10 text-center text-xs text-[#64748B]`}>{ship}호선 근무자를 찾는 중...</div>;
  const items = crew.filter((item) => !shift || item.shift === shift);
  if (!items.length) return <div className={`${box} py-10 text-center text-xs text-[#64748B]`}>올라온 근무표에 {ship}호선 {shift || 'CABIN'} 근무가 없습니다.</div>;

  const periods: Crew[][] = [];
  items.forEach((item) => {
    const last = periods[periods.length - 1];
    if (last && item.date <= shiftDate(last[last.length - 1].date, GAP)) last.push(item);
    else periods.push([item]);
  });
  const today = todayKey();
  const endOf = (period: Crew[]) => period[period.length - 1].date;
  // 진행 중이거나 예정된 작업을 먼저, 끝난 작업은 최근 것부터
  const sorted = [...periods.filter((period) => endOf(period) >= today), ...periods.filter((period) => endOf(period) < today).reverse()];
  return (
    <div className="space-y-3">
      {sorted.map((period, index) => {
        const dates = Array.from({ length: (Date.parse(endOf(period)) - Date.parse(period[0].date)) / 86400_000 + 1 }, (_, i) => shiftDate(period[0].date, i));
        const names = Array.from(new Set(period.map((item) => item.name)));
        // 끝난 작업은 접어 둡니다. 모두 끝났으면 가장 최근 작업을 펼칩니다.
        const open = endOf(period) >= today || index === 0;
        return (
          <details key={`${ship}-${shift}-${period[0].date}`} open={open} className={box}>
            <summary className="min-h-11 cursor-pointer p-3 text-sm font-bold text-[#243B5A]">{ship}호선 {period[0].date.slice(0, 4)}년 {range(period)} <span className="text-xs font-semibold text-[#64748B]">· {names.length}명{endOf(period) < today ? ' · 종료' : ''}</span></summary>
            <div className="space-y-3 border-t border-[#E2E5E9] p-3 text-xs text-[#1F2937]">
              {SHIFTS.map((name) => {
                const list = period.filter((item) => item.shift === name);
                if (!list.length) return null;
                return (
                  <p key={name} className="font-bold"><span className={`mr-1.5 rounded px-2 py-0.5 ${codeStyle(`S${ship} ${name}`)}`}>{name}</span>{range(list)}</p>
                );
              })}
              {/* 근무표와 같은 표: 세로는 사람(시작한 순서), 가로는 날짜. 이름은 옆으로 밀어도 고정됩니다. */}
              <div className="max-h-[70dvh] w-fit max-w-full overflow-auto rounded-lg border border-[#E2E5E9]">
                <table className="border-separate border-spacing-0 text-center text-2xs">
                  <thead><tr>
                    <th className="sticky left-0 top-0 z-30 min-w-24 border-b border-r border-[#E2E5E9] bg-[#F5F6F8] p-1.5 text-left text-xs">이름</th>
                    {dates.map((date) => <th key={date} className={`sticky top-0 z-20 min-w-10 border-b border-r border-[#E2E5E9] p-1 ${date === today ? 'bg-amber-200' : 'bg-[#F5F6F8]'} ${weekdayOf(date) === 0 ? 'text-rose-600' : weekdayOf(date) === 6 ? 'text-blue-600' : ''}`}>{short(date)}<br />{WEEKDAYS[weekdayOf(date)]}</th>)}
                  </tr></thead>
                  <tbody>{names.map((name) => (
                    <tr key={name}>
                      <th className="sticky left-0 z-10 whitespace-nowrap border-b border-r border-[#E2E5E9] bg-white p-1.5 text-left text-xs">{name} <span className="text-2xs font-normal text-[#64748B]">{period.filter((item) => item.name === name).length}일</span></th>
                      {dates.map((date) => {
                        const work = period.find((item) => item.name === name && item.date === date);
                        return <td key={date} className={`h-9 border-b border-r border-[#E2E5E9] p-0.5 font-semibold leading-tight ${work ? codeStyle(`S${ship} ${work.shift}`) : 'bg-white'}`}>{work && <>{ship}<br />{work.shift}{work.half && <span className="mx-auto mt-0.5 block w-fit rounded bg-amber-100 px-0.5 text-2xs text-amber-900">{work.half}</span>}</>}</td>;
                      })}
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            </div>
          </details>
        );
      })}
    </div>
  );
}
