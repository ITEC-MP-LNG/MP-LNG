'use client';

// 업무 > CABIN: 근무표에 있는 그날의 호선별 인원과 공정을 보여줍니다. (업무 테이블에는 저장하지 않음)
import { useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Pencil, RefreshCw } from 'lucide-react';
import CalendarDatePicker from '@/components/CalendarDatePicker';
import CabinEditDialog from '@/components/schedule/CabinEditDialog';
import { cabinDayOf, cabinOf, clearMyScheduleCache, dateKey, monthLabel, SCHEDULE_MENU_ENABLED, shiftDate, todayKey, WEEKDAYS, weekdayOf, type CabinMonth } from '@/lib/workSchedule';

export default function CabinSchedule({ date, onDate, data, loading, error, onRefresh, ship, onCall }: {
  date: string;
  onDate: (date: string) => void;
  data?: CabinMonth;
  loading: boolean;
  error: string;
  onRefresh: () => void;
  /** 'ALL' 또는 호선 이름(예: 8301(DF)) */
  ship: string;
  onCall: (name: string) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const canEdit = SCHEDULE_MENU_ENABLED && !!data?.manager && data.months.includes(data.month);
  // 근무표에 나오는 호선(공정 스케줄과 인원 기준)
  const ships = Array.from(new Set([...(data?.chart || []).flatMap((row) => row.ships), ...(data?.crew || []).map((item) => cabinOf(item.code)?.ship || '')])).filter(Boolean).sort();
  const only = /\d{4}/.exec(ship)?.[0];
  const list = cabinDayOf(data, date).filter((item) => ship === 'ALL' || item.ship === only);
  const has = !!data?.months.includes(data.month);
  const next = data?.months.find((month) => month > date.slice(0, 7)) || data?.months.at(-1);
  const step = 'flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-[#243B5A] hover:bg-[#F5F6F8]';

  const crew = (label: string, people: { name: string; half: string | null }[], tone: string) => (
    <div>
      <div className="mb-1 text-2xs font-bold text-[#64748B]">{label} ({people.length}명)</div>
      {people.length ? <div className="flex flex-wrap gap-1.5">
        {people.map((person, i) => <button key={`${person.name}-${i}`} type="button" title={`${person.name} 전화 연결`} onClick={() => onCall(person.name)} className={`inline-flex min-h-8 items-center gap-1 rounded-full border px-2.5 text-xs font-semibold text-[#243B5A] ${tone}`}>📞 {person.name}{person.half && <span className="text-2xs font-bold text-amber-700">{person.half.slice(0, 2)} 반차</span>}</button>)}
      </div> : <div className="text-xs text-[#94A3B8]">없음</div>}
    </div>
  );

  return (
    <section className="space-y-2 rounded-xl border border-[#E2E5E9] bg-white p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-xs font-bold text-[#243B5A]"><CalendarDays className="h-4 w-4" /> 근무표 CABIN 편성</h3>
        <span className="flex gap-1.5">
        {canEdit && <button type="button" onClick={() => setEditing(only || '')} className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-[#E2E5E9] px-2.5 text-2xs font-bold text-[#243B5A] hover:bg-[#F5F6F8]"><Pencil className="h-3.5 w-3.5" /> 호선 추가·수정</button>}
        <button type="button" onClick={onRefresh} disabled={loading} className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-[#E2E5E9] px-2.5 text-2xs font-bold text-[#243B5A] hover:bg-[#F5F6F8] disabled:opacity-40"><RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> 새로고침</button>
        </span>
      </div>
      <div className="flex items-center justify-between gap-1">
        <button type="button" aria-label="이전 날" className={step} onClick={() => onDate(shiftDate(date, -1))}><ChevronLeft className="h-5 w-5" /></button>
        <div className="min-w-0 flex-1 sm:max-w-xs"><CalendarDatePicker label={`${Number(date.slice(5, 7))}월 ${Number(date.slice(8))}일 (${WEEKDAYS[weekdayOf(date)]})${date === todayKey() ? ' 오늘' : ''}`} value={date} onChange={(value) => { if (value) onDate(value); }} /></div>
        <button type="button" aria-label="다음 날" className={step} onClick={() => onDate(shiftDate(date, 1))}><ChevronRight className="h-5 w-5" /></button>
      </div>
      {error ? <div className="rounded-lg bg-rose-50 p-3 text-xs font-semibold text-rose-700">{error}</div>
        : !data ? <div className="py-6 text-center text-xs text-[#64748B]">근무표를 불러오는 중...</div>
        : !has ? <div className="space-y-2 rounded-lg bg-[#F5F6F8] p-3 text-center text-xs text-[#64748B]">
            <p>{monthLabel(date.slice(0, 7))} 근무표가 없어 직접 등록한 CABIN 업무만 표시합니다.</p>
            {next && <button type="button" onClick={() => onDate(dateKey(next, 1))} className="min-h-9 rounded-lg border border-[#E2E5E9] bg-white px-3 text-2xs font-bold text-[#243B5A]">{monthLabel(next)} 근무표 보기</button>}
          </div>
        : !list.length ? <div className="py-6 text-center text-xs text-[#64748B]">이날은 근무표에 CABIN 근무가 없습니다.</div>
        : <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
            {list.map((item) => (
              <article key={item.ship} className="space-y-2.5 rounded-lg border border-[#E2E5E9] p-3">
                <div className="flex items-start gap-2">
                  <span className="shrink-0 rounded bg-[#243B5A] px-2 py-0.5 text-xs font-bold text-white">{item.ship}</span>
                  {item.jobs.length ? <ul className="space-y-0.5 text-xs font-bold text-[#1F2937]">{item.jobs.map((job) => <li key={job}>{job}</li>)}</ul> : <span className="text-xs text-[#94A3B8]">업무명 없음</span>}
                  {canEdit && <button type="button" aria-label={`${item.ship} 인원·업무 수정`} onClick={() => setEditing(item.ship)} className="-mt-1 ml-auto inline-flex min-h-9 shrink-0 items-center gap-1 rounded-lg border border-[#E2E5E9] px-2.5 text-2xs font-bold text-[#243B5A] hover:bg-[#F5F6F8]"><Pencil className="h-3 w-3" /> 수정</button>}
                </div>
                {crew(item.three ? 'Day (A·1)' : '주간', item.day, 'border-blue-100 bg-blue-50 hover:bg-blue-100')}
                {item.three && crew('Evening (B·2)', item.evening, 'border-amber-200 bg-amber-50 hover:bg-amber-100')}
                {crew(item.three ? 'Night (C·3)' : '야간', item.night, 'border-violet-100 bg-violet-50 hover:bg-violet-100')}
              </article>
            ))}
          </div>}
      {editing !== null && <CabinEditDialog date={date} ship={editing} ships={ships} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); clearMyScheduleCache(); onRefresh(); }} />}
    </section>
  );
}
