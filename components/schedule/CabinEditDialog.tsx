'use client';

// 업무 > CABIN: 하루치 호선 인원 수정. 저장하면 근무표가 바뀌고 CABIN 화면과 본인 근무표에 함께 반영됩니다.
import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { AppSelect } from '@/components/AppSelect';
import { TopLayer } from '@/components/TopLayer';
import { cabinOf, callScheduleApi, codeStyle, dateKey, displayCode, resolveDay, WEEKDAYS, weekdayOf, type ManageMonth } from '@/lib/workSchedule';

const SHIFTS = ['주간', '야간'] as const;
const button = 'min-h-11 rounded-lg px-4 text-xs font-bold disabled:opacity-40';

export default function CabinEditDialog({ date, ship: initialShip, ships, onClose, onSaved }: {
  date: string; ship: string; ships: string[]; onClose: () => void; onSaved: () => void;
}) {
  const [data, setData] = useState<ManageMonth | null>(null);
  const [ship, setShip] = useState(initialShip || ships[0] || '');
  const [changes, setChanges] = useState<Record<string, string>>({});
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
  const setCode = (id: string, code: string) => setChanges((prev) => ({ ...prev, [id]: code }));
  const nameOf = (id: string) => people.find((person) => person.id === id)?.name || '';

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await callScheduleApi('set-cabin', { month, day, changes: people.filter((p) => p.id in changes).map((p) => ({ rowId: p.id, from: p.base, code: changes[p.id] })) });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : '저장에 실패했습니다.');
      setBusy(false);
    }
  };

  return (
    <TopLayer>
      <div className="fixed inset-0 z-[90000] flex items-end justify-center bg-slate-900/40 sm:items-center sm:p-4">
        <div role="dialog" aria-modal="true" aria-label="CABIN 인원 수정" className="flex max-h-[94dvh] w-full max-w-md flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
          <div className="flex items-center justify-between border-b border-[#E2E5E9] px-4 py-2">
            <h2 className="text-sm font-bold text-[#243B5A]">CABIN 인원 수정 · {Number(date.slice(5, 7))}월 {day}일 ({WEEKDAYS[weekdayOf(date)]})</h2>
            <button type="button" onClick={onClose} disabled={busy} aria-label="닫기" className="flex h-11 w-11 items-center justify-center rounded-lg text-[#64748B] hover:bg-[#F5F6F8]"><X className="h-5 w-5" /></button>
          </div>
          <div className="space-y-3 overflow-y-auto p-3">
            <AppSelect ariaLabel="수정할 호선" className="min-h-11 w-full rounded-lg border border-[#E2E5E9] bg-white px-3 text-xs font-semibold" value={ship} onChange={setShip} options={ships.map((s) => ({ value: s, label: `${s}호선` }))} />
            {!data && !error && <div className="py-10 text-center text-xs text-[#64748B]">근무표를 불러오는 중...</div>}
            {data && SHIFTS.map((shift) => {
              const code = `S${ship} ${shift}`;
              const crew = people.filter((person) => person.code === code);
              const other = shift === '주간' ? '야간' : '주간';
              return (
                <section key={shift} className="space-y-2 rounded-xl border border-[#E2E5E9] p-3">
                  <h3 className="text-xs font-bold text-[#1F2937]">{shift} ({crew.length}명)</h3>
                  {crew.map((person) => (
                    <div key={person.id} className="flex items-center justify-between gap-2 rounded-lg bg-[#F5F6F8] py-1 pl-3 pr-1 text-xs">
                      <b>{person.name}</b>
                      <span className="flex gap-1">
                        <button type="button" disabled={busy} onClick={() => setCode(person.id, `S${ship} ${other}`)} className="min-h-10 rounded-lg border border-[#E2E5E9] bg-white px-2.5 font-bold text-[#243B5A]">{other}으로</button>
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
              <button type="button" onClick={() => setChanges({})} className="min-h-9 font-bold underline">처음으로 되돌리기</button>
            </section>}
            {error && <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700">{error}</div>}
          </div>
          <div className="flex justify-end gap-2 border-t border-[#E2E5E9] p-3 pb-[calc(12px+env(safe-area-inset-bottom))]">
            <button type="button" disabled={busy} onClick={onClose} className={`${button} border border-[#E2E5E9] text-[#243B5A]`}>취소</button>
            <button type="button" disabled={busy || !Object.keys(changes).length} onClick={save} className={`${button} bg-[#243B5A] text-white`}>{busy ? '저장 중...' : '저장'}</button>
          </div>
        </div>
      </div>
    </TopLayer>
  );
}
