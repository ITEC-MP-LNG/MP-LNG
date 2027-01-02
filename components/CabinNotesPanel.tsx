'use client';

// 관리자 업무 > CABIN: 근무자가 적은 최근 2주 특이사항
import { useCallback, useEffect, useState } from 'react';
import { callCabinNotes, noteTime, type CabinNote } from '@/lib/cabin';

export default function CabinNotesPanel({ ship }: { /** 'ALL' 또는 호선 번호 */ ship: string }) {
  const [notes, setNotes] = useState<CabinNote[] | null>(null);
  const [error, setError] = useState('');
  const [asking, setAsking] = useState('');
  const load = useCallback(async () => {
    try {
      const result = await callCabinNotes('list');
      setNotes(result.notes || []);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '불러오지 못했습니다.');
    }
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load]);
  const remove = async (id: string) => {
    try {
      await callCabinNotes('delete', { id });
      setNotes(prev => (prev || []).filter(note => note.id !== id));
    } catch (e) {
      setError(e instanceof Error ? e.message : '지우지 못했습니다.');
    }
    setAsking('');
  };
  const list = (notes || []).filter(note => ship === 'ALL' || note.ship === ship);
  return (
    <details open={list.length > 0} className="rounded-xl border border-[#E2E5E9] bg-white text-xs">
      <summary className="flex min-h-11 cursor-pointer items-center justify-between px-3 font-bold text-[#243B5A]"><span>근무자 특이사항 {notes ? `${list.length}건` : ''} <span className="text-2xs font-normal text-[#64748B]">최근 2주</span></span>
        <button type="button" onClick={event => { event.preventDefault(); void load(); }} className="min-h-9 rounded-lg border border-[#E2E5E9] px-2.5 text-2xs font-bold">새로고침</button></summary>
      <div className="max-h-72 space-y-1.5 overflow-y-auto border-t border-[#E2E5E9] p-2.5">
        {error && <p className="rounded-lg bg-rose-50 p-2 font-semibold text-rose-700">{error}</p>}
        {!error && !list.length && <p className="py-3 text-center text-[#64748B]">{notes ? '등록된 특이사항이 없습니다.' : '불러오는 중...'}</p>}
        {list.map(note => (
          <article key={note.id} className={`rounded-lg border p-2.5 ${note.notified ? 'border-amber-300 bg-amber-50' : 'border-[#E2E5E9] bg-[#F8FAFC]'}`}>
            <div className="flex items-start justify-between gap-2 text-2xs text-[#64748B]">
              <span><b className="text-[#243B5A]">{note.ship}</b> · {note.work_date.slice(5).replace('-', '/')} 근무{note.title ? ` · ${note.title}` : ''}<br /><b>{note.author_name}</b> · {noteTime(note.created_at)}{note.notified && <b className="text-amber-800"> · 전달 요청</b>}</span>
              {asking === note.id
                ? <span className="flex shrink-0 gap-1"><button type="button" onClick={() => void remove(note.id)} className="min-h-9 rounded-lg bg-rose-700 px-2.5 font-bold text-white">지우기</button><button type="button" onClick={() => setAsking('')} className="min-h-9 rounded-lg border border-[#E2E5E9] bg-white px-2.5 font-bold">취소</button></span>
                : <button type="button" aria-label="특이사항 지우기" onClick={() => setAsking(note.id)} className="min-h-9 shrink-0 px-2 font-bold underline">지우기</button>}
            </div>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm text-[#1F2937]">{note.content}</p>
          </article>
        ))}
      </div>
    </details>
  );
}
