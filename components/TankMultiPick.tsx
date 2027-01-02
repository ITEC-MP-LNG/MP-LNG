'use client';

// 화물창 여러 개 선택 (CABIN 등록). 값은 'TK1, TK2'로 저장합니다.
import { useState } from 'react';
import { joinTanks, splitTanks } from '@/lib/cabin';

const FULL = ['TK1', 'TK2', 'TK3', 'TK4'];

export default function TankMultiPick({ options, value, onChange }: { options: string[]; value: string; onChange: (value: string) => void }) {
  const [typed, setTyped] = useState('');
  const picked = splitTanks(value);
  const all = FULL.every(tank => picked.includes(tank));
  const set = (tanks: string[]) => onChange(joinTanks(tanks));
  const toggle = (tank: string) => set(picked.includes(tank) ? picked.filter(item => item !== tank) : [...picked, tank]);
  const addTyped = () => { if (typed.trim()) { set([...picked, ...splitTanks(typed)]); setTyped(''); } };
  const chip = (on: boolean) => `min-h-10 rounded-full border px-3.5 text-xs font-semibold ${on ? 'border-[#243B5A] bg-[#243B5A] text-white' : 'border-[#E2E5E9] bg-white text-[#475569]'}`;
  return (
    <div role="group" aria-label="화물창 여러 개 선택" className="space-y-1.5">
      <div className="flex flex-wrap gap-1.5">
        <button type="button" aria-pressed={all} onClick={() => set(all ? picked.filter(tank => !FULL.includes(tank)) : [...picked, ...FULL])} className={`${chip(all)} border-dashed font-bold`}>TK1~4 전체</button>
        {Array.from(new Set([...options, ...picked])).map(tank => <button key={tank} type="button" aria-pressed={picked.includes(tank)} onClick={() => toggle(tank)} className={chip(picked.includes(tank))}>{tank}</button>)}
      </div>
      <div className="flex gap-1.5">
        <input value={typed} aria-label="화물창 직접 입력" placeholder="직접 입력" onChange={event => setTyped(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addTyped(); } }} className="min-h-10 min-w-0 flex-1 rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-3 text-xs" />
        <button type="button" onClick={addTyped} disabled={!typed.trim()} className="min-h-10 rounded-lg border border-[#E2E5E9] bg-white px-3 text-xs font-bold text-[#243B5A] disabled:opacity-40">추가</button>
      </div>
      {picked.length > 0 && <p className="text-2xs text-[#64748B]">선택: {joinTanks(picked)}</p>}
    </div>
  );
}
