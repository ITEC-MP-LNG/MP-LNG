'use client';

// 계정 메뉴 > 근무표 보기: 본인 한 달 근무표와 연차·반차·대휴 설정
import { useCallback, useEffect, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, ExternalLink, RefreshCw, X } from 'lucide-react';
import MonthGrid, { type DayCell } from '@/components/schedule/MonthGrid';
import { TopLayer, TopNotice } from '@/components/TopLayer';
import {
  cabinOf, callScheduleApi, codeStyle, dateKey, daysInMonth, displayCode, isErpLeave, isLeaveMonth, isOffCode, jobsOf, leaveMark, loadMyMonth, monthLabel, resolveDay,
  saveMyMonth, todayKey, WEEKDAYS, weekdayOf, type Leave, type LeaveKind, type MyMonth,
} from '@/lib/workSchedule';

const LEAVES: { kind: LeaveKind; label: string }[] = [
  { kind: '연차', label: '연차' },
  { kind: '오전반차', label: '오전 반차' },
  { kind: '오후반차', label: '오후 반차' },
  { kind: '대휴', label: '대휴 신청' },
];
const FRESH_MS = 10 * 60 * 1000;

export default function MySchedule({ userId, onClose, onLoaded }: { userId: string; onClose: () => void; onLoaded: (data: MyMonth) => void }) {
  const [data, setData] = useState<MyMonth | null>(null);
  const [day, setDay] = useState(1);
  // 여러 날 선택: null이면 하루씩 보는 상태
  const [multi, setMulti] = useState<Set<number> | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // 연차·반차를 등록한 직후에 보여주는 ERP 안내
  const [erpGuide, setErpGuide] = useState<{ days: number[]; kind: LeaveKind } | null>(null);

  const load = useCallback(async (month?: string, maxAge = FRESH_MS) => {
    setBusy(true);
    setError('');
    try {
      const next = await loadMyMonth(userId, month, maxAge);
      const today = todayKey();
      setData(next);
      setMulti(null);
      setDay(next.month === today.slice(0, 7) ? Number(today.slice(8)) : 1);
      onLoaded(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : '근무표를 불러오지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }, [userId, onLoaded]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 3500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const leaveOf = (target: number): Leave | undefined => data?.leaves.find((item) => item.date === dateKey(data.month, target));
  const dayOf = (target: number) => resolveDay(data?.row?.days[target], leaveOf(target), data?.off.includes(dateKey(data.month, target)));

  // 토·일·공휴일에는 신청할 수 없고, 이미 정해 둔 것은 취소만 됩니다.
  const holidayOn = (target: number) => !!data && ([0, 6].includes(weekdayOf(dateKey(data.month, target))) || !!data.holidays?.includes(dateKey(data.month, target)));
  const leaveMonth = !!data && isLeaveMonth(data.month);
  const editableOn = (target: number) => {
    const cell = dayOf(target);
    return leaveMonth && !!data?.row && dateKey(data.month, target) >= todayKey() && (!!leaveOf(target) || (!holidayOn(target) && !!cell.base && !isOffCode(cell.code)));
  };
  const pickDay = (target: number) => {
    if (!multi) { setDay(target); return; }
    if (!editableOn(target)) { setNotice(`${target}일은 휴무이거나 지난 날이라 선택할 수 없습니다.`); return; }
    const next = new Set(multi);
    if (next.has(target)) next.delete(target); else next.add(target);
    setMulti(next);
  };

  const setLeave = async (kind: LeaveKind | null, targets: number[]) => {
    if (!data || !targets.length) return;
    // 이미 같은 휴가로 등록된 날은 빼고 저장합니다. (ERP 안내에도 새로 등록한 날만 나옴)
    const days = targets.filter((target) => { const now = leaveOf(target); return !kind || now?.kind !== kind || now.status === 'rejected'; });
    if (!days.length) { setNotice(`이미 ${kind}로 등록된 날입니다.`); return; }
    const dates = days.map((target) => dateKey(data.month, target));
    const hadErp = days.some((target) => isErpLeave(leaveOf(target)?.kind));
    const label = days.length > 1 ? `${days.length}일` : `${days[0]}일`;
    setBusy(true);
    try {
      const { leaves } = await callScheduleApi<{ leaves: Leave[] }>('leave-many', { dates, kind });
      const next = { ...data, leaves: [...data.leaves.filter((item) => !dates.includes(item.date)), ...leaves] };
      setData(next);
      saveMyMonth(userId, next);
      onLoaded(next);
      setMulti(null);
      if (isErpLeave(kind)) setErpGuide({ days, kind: kind! });
      else if (kind) setNotice(`${label} ${kind}를 신청했습니다. 담당자가 승인하면 확정됩니다.`);
      else setNotice(hadErp ? '취소했습니다. ERP에 올렸다면 ERP에서도 취소해 주세요.' : '취소했습니다.');
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '저장에 실패했습니다.');
    } finally {
      setBusy(false);
    }
  };

  const months = data?.months || [];
  const at = data ? months.indexOf(data.month) : -1;
  const cells: Record<number, DayCell> = {};
  let work = 0;
  let night = 0;
  let off = 0;
  if (data?.row) {
    for (let d = 1; d <= daysInMonth(data.month); d++) {
      const leave = leaveOf(d);
      const { code } = dayOf(d);
      cells[d] = { code, mark: leaveMark(leave), note: data.row.notes?.[d] };
      if (!code) continue;
      if (isOffCode(code)) off++;
      else { work++; if (cabinOf(code)?.shift === '야간' || code === '야간') night++; }
    }
  }

  const leave = data ? leaveOf(day) : undefined;
  const current = dayOf(day);
  const cabin = cabinOf(current.code) || (current.code.endsWith('반차') ? cabinOf(current.base) : null);
  const jobs = data && cabin ? jobsOf(data.chart, cabin.ship, day) : [];
  const date = data ? dateKey(data.month, day) : '';
  const isHoliday = holidayOn(day);
  const canEdit = editableOn(day);
  const picked = Array.from(multi || []).sort((a, b) => a - b);
  const pickedNew = picked.filter((target) => !holidayOn(target));
  const pickedLeaves = picked.filter((target) => leaveOf(target));
  const dayLabel = (target: number) => `${Number(date.slice(5, 7))}/${target}(${WEEKDAYS[weekdayOf(dateKey(date.slice(0, 7), target))]})`;

  return (
    <TopLayer>
      <TopNotice message={notice} tone="auto" />
      <div className="fixed inset-0 z-[2147482000] flex items-center justify-center bg-slate-900/40 p-4" onClick={onClose}>
        <div role="dialog" aria-modal="true" aria-label="내 근무표" onClick={(e) => e.stopPropagation()} className="flex max-h-[94dvh] w-full max-w-md flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
          <div className="flex items-center justify-between border-b border-[#E2E5E9] px-4 py-2">
            <h2 className="flex items-center gap-2 text-sm font-bold text-[#243B5A]"><CalendarDays className="h-4 w-4" /> 내 근무표</h2>
            <div className="flex">
              <button type="button" onClick={() => load(data?.row ? data.month : undefined, 0)} disabled={busy} aria-label="새로고침" className="flex h-11 w-11 items-center justify-center rounded-lg text-[#64748B] hover:bg-[#F5F6F8] disabled:opacity-40"><RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} /></button>
              <button type="button" onClick={onClose} aria-label="닫기" className="flex h-11 w-11 items-center justify-center rounded-lg text-[#64748B] hover:bg-[#F5F6F8]"><X className="h-5 w-5" /></button>
            </div>
          </div>
          <div className="space-y-3 overflow-y-auto p-3 pb-[calc(12px+env(safe-area-inset-bottom))]">
            {error && <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700">{error}</div>}
            {!data && busy && <div className="py-16 text-center text-xs text-[#64748B]">근무표를 불러오는 중...</div>}
            {data && months.length > 0 && (
              <div className="flex items-center justify-between">
                <button type="button" disabled={busy || at <= 0} onClick={() => load(months[at - 1])} aria-label="이전 달" className="flex h-11 w-11 items-center justify-center rounded-lg hover:bg-[#F5F6F8] disabled:opacity-25"><ChevronLeft className="h-5 w-5" /></button>
                <div className="text-center">
                  <div className="text-base font-extrabold text-[#243B5A]">{monthLabel(data.month)}</div>
                  {data.row && <div className="text-[11px] text-[#64748B]">근무 {work}일 (야간 {night}일) · 휴무 {off}일</div>}
                </div>
                <button type="button" disabled={busy || at < 0 || at >= months.length - 1} onClick={() => load(months[at + 1])} aria-label="다음 달" className="flex h-11 w-11 items-center justify-center rounded-lg hover:bg-[#F5F6F8] disabled:opacity-25"><ChevronRight className="h-5 w-5" /></button>
              </div>
            )}
            {data && !data.row && (
              <div className="rounded-xl border border-dashed border-[#CBD5E1] px-4 py-12 text-center text-xs leading-relaxed text-[#64748B]">
                {months.length ? <>이 달 근무표에 등록된 내 근무가 없습니다.<br />이름이 연결되지 않았다면 근무표 담당자에게 알려주세요.</> : '아직 올라온 근무표가 없습니다.'}
              </div>
            )}
            {data?.row && <>
              {!leaveMonth && <p className="rounded-lg bg-[#F5F6F8] px-3 py-2 text-center text-[11px] text-[#64748B]">{data.month < todayKey().slice(0, 7) ? '지난 달은 근무 내역만 볼 수 있습니다.' : '연차·반차·대휴는 이번 달과 다음 달만 등록할 수 있습니다.'}</p>}
              {leaveMonth && <button type="button" aria-pressed={!!multi} disabled={busy} onClick={() => setMulti(multi ? null : new Set(canEdit ? [day] : []))}
                className={`min-h-11 w-full rounded-lg border text-xs font-bold ${multi ? 'border-[#243B5A] bg-white text-[#243B5A]' : 'border-[#243B5A] bg-[#243B5A] text-white'}`}>{multi ? '여러 날 선택 그만하기' : '연차·반차·대휴 여러 날 선택'}</button>}
              <MonthGrid month={data.month} cells={cells} selected={multi || new Set([day])} onSelect={pickDay} holidays={data.holidays} />
              {multi && <section aria-label="여러 날 등록" className="space-y-2.5 rounded-xl border border-[#E2E5E9] bg-[#F5F6F8] p-3">
                <div className="text-sm font-bold text-[#1F2937]">{picked.length ? `${picked.length}일 선택됨` : '달력에서 날짜를 여러 개 누르세요.'}</div>
                {picked.length > 0 && <p className="text-xs leading-relaxed text-[#64748B]">{picked.map(dayLabel).join(', ')}</p>}
                <div className="grid grid-cols-2 gap-1.5">
                  {LEAVES.map(({ kind, label }) => <button key={kind} type="button" disabled={busy || !pickedNew.length} onClick={() => setLeave(kind, pickedNew)} className="min-h-11 rounded-lg border border-[#E2E5E9] bg-white text-xs font-bold text-[#1F2937] disabled:opacity-50">{label}{pickedNew.length > 0 && ` (${pickedNew.length}일)`}</button>)}
                </div>
                {pickedLeaves.length > 0 && <button type="button" disabled={busy} onClick={() => setLeave(null, pickedLeaves)} className="min-h-11 w-full rounded-lg border border-rose-200 bg-white text-xs font-bold text-rose-700 disabled:opacity-50">등록한 휴가 {pickedLeaves.length}일 취소</button>}
                <p className="text-[11px] text-[#64748B]">휴무와 토·일·공휴일은 선택되지 않습니다. 달이 바뀌면 달마다 따로 등록해 주세요.</p>
              </section>}
              {!multi && <section className="space-y-2.5 rounded-xl border border-[#E2E5E9] bg-[#F5F6F8] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold text-[#1F2937]">{Number(data.month.slice(5))}월 {day}일 ({WEEKDAYS[weekdayOf(date)]})</span>
                  <span className={`rounded-full px-3 py-1 text-xs font-bold ${codeStyle(current.code)}`}>{displayCode(current.code) || '근무 없음'}</span>
                </div>
                {current.code !== current.base && current.base && <p className="text-[11px] text-[#64748B]">근무표: {displayCode(current.base)}</p>}
                {cells[day]?.note && <p className="break-words rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-950"><b>비고</b> {cells[day].note}</p>}
                {leave?.status === 'pending' && <p className="text-[11px] font-semibold text-violet-700">{leave.kind} 신청 중입니다. 담당자가 승인하면 확정됩니다.</p>}
                {leave?.status === 'rejected' && <p className="text-[11px] font-semibold text-rose-700">{leave.kind} 신청이 반려되어 근무표대로 근무합니다.</p>}
                {jobs.length > 0 && <ul className="space-y-1 rounded-lg bg-white p-2 text-xs text-[#1F2937]">
                  {jobs.map((job, i) => <li key={i} className="flex gap-2"><span className="w-12 shrink-0 font-bold text-[#64748B]">{job.tank}</span><span>{job.text}</span></li>)}
                </ul>}
                {leaveMonth && leave?.status === 'approved' && isErpLeave(leave.kind) && <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs leading-relaxed text-amber-900">
                  <p>정식 처리는 회사 ERP 결재 기준입니다. ERP에도 신청해 주세요.</p>
                  {data.erpUrl && <a href={data.erpUrl} target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-amber-300 bg-white font-bold"><ExternalLink className="h-4 w-4" /> ERP 신청서 열기</a>}
                </div>}
                {canEdit && <div className="space-y-1.5">
                  {!isHoliday && <div className="grid grid-cols-2 gap-1.5">
                    {LEAVES.map(({ kind, label }) => {
                      const on = leave?.kind === kind && leave.status !== 'rejected';
                      return <button key={kind} type="button" disabled={busy || on} onClick={() => setLeave(kind, [day])} className={`min-h-11 rounded-lg border text-xs font-bold transition ${on ? 'border-[#243B5A] bg-[#243B5A] text-white' : 'border-[#E2E5E9] bg-white text-[#1F2937] disabled:opacity-50'}`}>{label}</button>;
                    })}
                  </div>}
                  {leave && <button type="button" disabled={busy} onClick={() => setLeave(null, [day])} className="min-h-11 w-full rounded-lg border border-rose-200 bg-white text-xs font-bold text-rose-700 disabled:opacity-50">{leave.status === 'approved' ? `${leave.kind} 취소 (근무표대로)` : '신청 취소'}</button>}
                </div>}
              </section>}
            </>}
          </div>
        </div>
      </div>
      {erpGuide && data && <div className="fixed inset-0 z-[2147482100] flex items-center justify-center bg-slate-900/50 p-4">
        <div role="dialog" aria-modal="true" aria-label="ERP 신청 안내" className="w-full max-w-sm space-y-3 rounded-2xl bg-white p-4 shadow-2xl">
          <h3 className="text-base font-extrabold text-[#243B5A]">근무표에 등록했습니다</h3>
          <p className="text-sm leading-relaxed text-[#1F2937]">이제 <b>회사 ERP에도 결재를 올려 주세요.</b> 정식 처리는 ERP 결재 기준입니다.</p>
          <dl className="space-y-1.5 rounded-lg bg-[#F5F6F8] p-3 text-sm">
            <div className="flex justify-between"><dt className="shrink-0 pr-3 text-[#64748B]">날짜</dt><dd className="text-right font-bold">{erpGuide.days.map(dayLabel).join(', ')}</dd></div>
            <div className="flex justify-between"><dt className="text-[#64748B]">구분</dt><dd className="font-bold">{erpGuide.kind === '연차' ? `연차 (${erpGuide.days.length}일)` : `연차, 반일(${erpGuide.kind.slice(0, 2)})${erpGuide.days.length > 1 ? ` ${erpGuide.days.length}일` : ''}`}</dd></div>
          </dl>
          {data.erpUrl && <a href={data.erpUrl} target="_blank" rel="noopener noreferrer" onClick={() => setErpGuide(null)} className="flex min-h-12 items-center justify-center gap-1.5 rounded-lg bg-[#243B5A] text-sm font-bold text-white"><ExternalLink className="h-4 w-4" /> ERP 신청서 열기</a>}
          <button type="button" onClick={() => setErpGuide(null)} className="min-h-11 w-full rounded-lg border border-[#E2E5E9] text-sm font-bold text-[#243B5A]">나중에 하기</button>
        </div>
      </div>}
    </TopLayer>
  );
}
