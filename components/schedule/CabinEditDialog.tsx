'use client';

// 업무 > CABIN: 호선 인원과 업무 내용 수정. 저장하면 근무표가 바뀌고 CABIN 화면과 본인 근무표에 함께 반영됩니다.
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { AppSelect } from '@/components/AppSelect';
import { TopLayer } from '@/components/TopLayer';
import { cabinOf, callScheduleApi, codeStyle, dateKey, daysInMonth, displayCode, jobsOf, resolveDay, THREE_SHIFTS, TWO_SHIFTS, WEEKDAYS, weekdayOf, type Job, type ManageMonth } from '@/lib/workSchedule';

type JobRow = Job & { orig?: Job };
const sameJob = (a: Job, b: Job) => a.tank === b.tank && a.text === b.text;
const button = 'min-h-11 rounded-lg px-4 text-xs font-bold disabled:opacity-40';
const input = 'min-h-11 min-w-0 rounded-lg border border-[#E2E5E9] bg-white px-2.5 text-base text-[#1F2937] outline-none focus:border-[#243B5A] sm:text-xs';

export default function CabinEditDialog({ date, ship: initialShip, ships, onClose, onSaved }: {
  date: string; ship: string; ships: string[]; onClose: () => void; onSaved: () => void;
}) {
  const [data, setData] = useState<ManageMonth | null>(null);
  const [ship, setShip] = useState(initialShip || ships[0] || '');
  const [changes, setChanges] = useState<Record<string, string>>({});
  const [jobRows, setJobRows] = useState<Record<string, JobRow[]>>({});
  const [until, setUntil] = useState(Number(date.slice(8)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const month = date.slice(0, 7);
  const day = Number(date.slice(8));

  useEffect(() => {
    let alive = true;
    callScheduleApi<ManageMonth>('manage', { month })
      .then((result) => { if (alive) setData(result); })
      .catch((e) => { if (alive) setError(e instanceof Error ? e.message : '근무표를 불러오지 못했습니다.'); });
    return () => { alive = false; };
  }, [month]);

  // 휴가 승인까지 반영한 그날의 근무
  const people = (data?.rows || []).map((row) => {
    const leave = row.userId ? data?.leaves.find((item) => item.userId === row.userId && item.date === dateKey(month, day)) : undefined;
    const base = row.days[day] || '';
    return { id: row.id, name: row.name, team: row.team, base, code: changes[row.id] ?? resolveDay(base, leave).code };
  });
  // 이미 3교대로 편성된 호선은 3교대로 엽니다. 형태를 바꾸면 그날 인원을 맞는 조로 옮깁니다. (주간↔Day, 야간↔Night)
  const isThree = (target: string) => people.some((person) => { const cabin = cabinOf(person.code); return cabin?.ship === target && THREE_SHIFTS.includes(cabin.shift); });
  const [threeShips, setThreeShips] = useState<Record<string, boolean>>({});
  const three = threeShips[ship] ?? isThree(ship);
  const shifts = three ? THREE_SHIFTS : TWO_SHIFTS;
  const changeShiftType = (next: boolean) => {
    setThreeShips((prev) => ({ ...prev, [ship]: next }));
    const moved = Object.fromEntries(people.flatMap((person) => {
      const cabin = cabinOf(person.code);
      if (cabin?.ship !== ship) return [];
      const to = next ? { 주간: 'Day', 야간: 'Night' }[cabin.shift] : { Day: '주간', Evening: '야간', Night: '야간' }[cabin.shift];
      return to ? [[person.id, `S${ship} ${to}`]] : [];
    }));
    setChanges((prev) => ({ ...prev, ...moved }));
  };
  const setCode = (id: string, code: string) => setChanges((prev) => ({ ...prev, [id]: code }));
  const nameOf = (id: string) => people.find((person) => person.id === id)?.name || '';

  // ── 업무 내용 ──
  const origJobs = (target: string) => jobsOf(data?.chart || [], target, day);
  const rowsOf = (target: string): JobRow[] => jobRows[target] || origJobs(target).map((job) => ({ ...job, orig: job }));
  const setRows = (rows: JobRow[]) => setJobRows((prev) => ({ ...prev, [ship]: rows }));
  const jobRow = (index: number, patch: Partial<Job>) => setRows(rowsOf(ship).map((row, i) => (i === index ? { ...row, ...patch } : row)));
  /** 같은 업무가 이어지는 마지막 날 */
  const lastDayOf = (target: string, job: Job) => {
    let last = day;
    while (last < daysInMonth(month) && jobsOf(data?.chart || [], target, last + 1).some((other) => sameJob(other, job))) last++;
    return last;
  };
  /** 고친 내용을 날짜별 업무 목록으로 바꿉니다. 바뀐 업무만 고치므로 그날의 다른 업무는 그대로입니다. */
  const jobDays = (target: string) => {
    const rows = rowsOf(target).map((row) => ({ orig: row.orig, tank: row.tank.trim(), text: row.text.trim() }));
    const result: Record<string, Job[]> = {};
    for (let d = day; d <= until; d++) {
      const before = jobsOf(data?.chart || [], target, d);
      const after = before.flatMap((job) => {
        if (!origJobs(target).some((orig) => sameJob(orig, job))) return [job];
        const row = rows.find((item) => item.orig && sameJob(item.orig, job));
        return row?.text ? [{ tank: row.tank, text: row.text }] : [];
      });
      rows.forEach((row) => { if (!row.orig && row.text && !after.some((job) => sameJob(job, row))) after.push({ tank: row.tank, text: row.text }); });
      if (JSON.stringify(after.map((j) => [j.tank, j.text])) !== JSON.stringify(before.map((j) => [j.tank, j.text]))) result[d] = after;
    }
    return result;
  };
  const jobs = Object.keys(jobRows).map((target) => ({ ship: target, days: jobDays(target) })).filter((item) => Object.keys(item.days).length);
  const lastDays = Object.keys(jobRows).flatMap((target) => origJobs(target)
    .filter((orig) => !jobRows[target].some((row) => row.orig && sameJob(row.orig, orig) && sameJob(row, orig))).map((orig) => lastDayOf(target, orig)));
  const processEnd = Math.max(day, ...lastDays);

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await callScheduleApi('set-cabin', { month, day, changes: people.filter((p) => p.id in changes).map((p) => ({ rowId: p.id, from: p.base, code: changes[p.id] })), jobs });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : '저장에 실패했습니다.');
      setBusy(false);
    }
  };

  return (
    <TopLayer>
      <div className="fixed inset-0 z-[90000] flex items-end justify-center bg-slate-900/40 sm:items-center sm:p-4">
        <div role="dialog" aria-modal="true" aria-label="CABIN 인원·업무 수정" className="flex max-h-[94dvh] w-full max-w-md flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
          <div className="flex items-center justify-between border-b border-[#E2E5E9] px-4 py-2">
            <h2 className="text-sm font-bold text-[#243B5A]">CABIN 인원·업무 수정 · {Number(date.slice(5, 7))}월 {day}일 ({WEEKDAYS[weekdayOf(date)]})</h2>
            <button type="button" onClick={onClose} disabled={busy} aria-label="닫기" className="flex h-11 w-11 items-center justify-center rounded-lg text-[#64748B] hover:bg-[#F5F6F8]"><X className="h-5 w-5" /></button>
          </div>
          <div className="space-y-3 overflow-y-auto p-3">
            <AppSelect ariaLabel="수정할 호선" className="min-h-11 w-full rounded-lg border border-[#E2E5E9] bg-white px-3 text-xs font-semibold" value={ship} onChange={setShip} options={ships.map((s) => ({ value: s, label: `${s}호선` }))} />
            {!data && !error && <div className="py-10 text-center text-xs text-[#64748B]">근무표를 불러오는 중...</div>}
            {data && ship && <section aria-label="업무 내용" className="space-y-2 rounded-xl border border-[#E2E5E9] p-3">
              <h3 className="text-xs font-bold text-[#1F2937]">업무 내용</h3>
              {!rowsOf(ship).length && <p className="text-xs text-[#94A3B8]">이날 등록된 업무가 없습니다.</p>}
              {rowsOf(ship).map((row, i) => (
                <div key={i}>
                  <div className="flex gap-1.5">
                    <input value={row.tank} disabled={busy} maxLength={40} onChange={(e) => jobRow(i, { tank: e.target.value })} aria-label={`업무 ${i + 1} 탱크`} placeholder="TK 1" className={`${input} w-16 shrink-0`} />
                    <input value={row.text} disabled={busy} maxLength={200} onChange={(e) => jobRow(i, { text: e.target.value })} aria-label={`업무 ${i + 1} 내용`} placeholder="업무 내용" className={`${input} flex-1`} />
                    <button type="button" disabled={busy} aria-label={`업무 ${i + 1} 삭제`} onClick={() => setRows(rowsOf(ship).filter((_, index) => index !== i))} className="flex h-11 w-9 shrink-0 items-center justify-center rounded-lg text-rose-700 hover:bg-rose-50"><X className="h-4 w-4" /></button>
                  </div>
                  {row.orig && lastDayOf(ship, row.orig) > day && <p className="pl-[70px] pt-0.5 text-2xs text-[#64748B]">{lastDayOf(ship, row.orig)}일까지 이어지는 업무</p>}
                </div>
              ))}
              <button type="button" disabled={busy} onClick={() => setRows([...rowsOf(ship), { tank: '', text: '' }])} className="min-h-11 w-full rounded-lg border border-dashed border-[#94A3B8] bg-white text-xs font-semibold text-[#243B5A]">+ 업무 추가</button>
              {(jobs.length > 0 || until > day) && <label className="block space-y-1 text-2xs font-bold text-[#64748B]">바꾼 업무 내용을 적용할 날짜
                <AppSelect ariaLabel="업무 내용 적용 날짜" className="min-h-11 w-full rounded-lg border border-[#E2E5E9] bg-white px-3 text-xs font-semibold text-[#1F2937]" value={String(until)} onChange={(v) => setUntil(Number(v))}
                  options={Array.from({ length: daysInMonth(month) - day + 1 }, (_, i) => day + i).map((d) => ({ value: String(d), label: d === day ? `${day}일 하루만` : `${day}일 ~ ${d}일${d === processEnd ? ' (업무 끝까지)' : ''}` }))} />
              </label>}
            </section>}
            {data && ship && <AppSelect ariaLabel="근무 형태" className="min-h-11 w-full rounded-lg border border-[#E2E5E9] bg-white px-3 text-xs font-semibold" value={three ? '3' : '2'} onChange={(v) => { if ((v === '3') !== three) changeShiftType(v === '3'); }}
              options={[{ value: '2', label: '2교대 (주간 / 야간)' }, { value: '3', label: '3교대 (Day A·1 / Evening B·2 / Night C·3)' }]} />}
            {data && shifts.map((shift) => {
              const code = `S${ship} ${shift}`;
              const crew = people.filter((person) => person.code === code);
              return (
                <section key={shift} className="space-y-2 rounded-xl border border-[#E2E5E9] p-3">
                  <h3 className="text-xs font-bold text-[#1F2937]">{shift} ({crew.length}명)</h3>
                  {crew.map((person) => (
                    <div key={person.id} className="flex items-center justify-between gap-2 rounded-lg bg-[#F5F6F8] py-1 pl-3 pr-1 text-xs">
                      <b>{person.name}</b>
                      <span className="flex gap-1">
                        {shifts.filter((other) => other !== shift).map((other) => <button key={other} type="button" disabled={busy} aria-label={`${person.name} ${other}으로 옮기기`} onClick={() => setCode(person.id, `S${ship} ${other}`)} className="min-h-10 rounded-lg border border-[#E2E5E9] bg-white px-2 font-bold text-[#243B5A]">{other}{three ? '' : '으로'}</button>)}
                        <button type="button" disabled={busy} aria-label={`${person.name} 빼기`} onClick={() => setCode(person.id, [0, 6].includes(weekdayOf(date)) ? '휴무' : '주간')} className="min-h-10 rounded-lg border border-rose-200 bg-white px-2.5 font-bold text-rose-700">빼기</button>
                      </span>
                    </div>
                  ))}
                  <AppSelect ariaLabel={`${shift} 인원 추가`} placeholder="+ 인원 추가" className="min-h-11 w-full rounded-lg border border-dashed border-[#94A3B8] bg-white px-3 text-xs font-semibold text-[#243B5A]" value="" onChange={(id) => { if (id) setCode(id, code); }}
                    options={people.filter((person) => person.code !== code).map((person) => ({ value: person.id, label: `${person.name} (현재: ${displayCode(person.code) || '근무 없음'})` }))} />
                </section>
              );
            })}
            {Object.keys(changes).length > 0 && <section className="space-y-1.5 rounded-xl bg-amber-50 p-3 text-xs text-amber-900">
              <b>저장하면 근무표가 이렇게 바뀝니다</b>
              {people.filter((person) => person.id in changes).map((person) => (
                <div key={person.id} className="flex items-center justify-between gap-2">
                  <span>{nameOf(person.id)}: {displayCode(person.base) || '근무 없음'} →</span>
                  {cabinOf(person.code) ? <span className={`rounded px-2 py-1 font-bold ${codeStyle(person.code)}`}>{person.code}</span>
                    : <span className="flex gap-1">{['주간', '휴무'].map((code) => <button key={code} type="button" onClick={() => setCode(person.id, code)} className={`min-h-9 rounded-lg border px-3 font-bold ${person.code === code ? 'border-[#243B5A] bg-[#243B5A] text-white' : 'border-[#E2E5E9] bg-white text-[#1F2937]'}`}>{code}</button>)}</span>}
                </div>
              ))}
              <button type="button" onClick={() => { setChanges({}); setThreeShips({}); }} className="min-h-9 font-bold underline">처음으로 되돌리기</button>
            </section>}
            {error && <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700">{error}</div>}
          </div>
          <div className="flex justify-end gap-2 border-t border-[#E2E5E9] p-3 pb-[calc(12px+env(safe-area-inset-bottom))]">
            <button type="button" disabled={busy} onClick={onClose} className={`${button} border border-[#E2E5E9] text-[#243B5A]`}>취소</button>
            <button type="button" disabled={busy || (!Object.keys(changes).length && !jobs.length)} onClick={save} className={`${button} bg-[#243B5A] text-white`}>{busy ? '저장 중...' : '저장'}</button>
          </div>
        </div>
      </div>
    </TopLayer>
  );
}
