'use client';

// 직원 화면의 CABIN 근무: 완료·진행 안 됨 버튼 없이 근무 내용과 특이사항만 다룹니다.
import { useEffect, useState } from 'react';
import { callCabinNotes, noteTime, type CabinNote } from '@/lib/cabin';

export type CabinCard = {
  key: string; date: string; shipKey: string; ship: string; tank: string; jobs: string[]; description?: string;
  /** 내 근무 시간대. 내가 배정되지 않은 업무면 빈칸 */
  shift: string; crew: { label: string; names: string[] }[]; taskId?: string;
};

export default function CabinWorkEmployee({ cards, today, userId, onCall }: { cards: CabinCard[]; today: string; userId: string; onCall: (name: string) => void }) {
  const [notes, setNotes] = useState<CabinNote[]>([]);
  const [editor, setEditor] = useState<{ card: CabinCard; text: string; notify: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const shipList = Array.from(new Set(cards.filter(card => card.shift).map(card => card.shipKey))).sort().join('|');

  useEffect(() => {
    if (!shipList) return;
    let alive = true;
    callCabinNotes('mine', { ships: shipList.split('|') })
      .then(result => { if (alive) setNotes(result.notes || []); })
      .catch(error => { if (alive) setMessage(`특이사항을 불러오지 못했습니다: ${error.message}`); });
    return () => { alive = false; };
  }, [shipList]);

  const save = async () => {
    if (!editor?.text.trim() || busy) return;
    setBusy(true);
    try {
      const { card, text, notify } = editor;
      const { note } = await callCabinNotes<{ note: CabinNote }>('add', { date: card.date, content: text.trim(), notify, ...(card.taskId ? { taskId: card.taskId } : { ship: card.shipKey, title: card.jobs.join(', ') }) });
      setNotes(prev => [...prev, note]);
      setEditor(null);
      setMessage(notify ? '특이사항을 저장하고 관리자에게 알렸습니다.' : '특이사항을 저장했습니다.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '저장하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  };
  const remove = async (note: CabinNote) => {
    if (busy) return;
    setBusy(true);
    try {
      await callCabinNotes('delete', { id: note.id });
      setNotes(prev => prev.filter(item => item.id !== note.id));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '지우지 못했습니다.');
    } finally {
      setBusy(false);
    }
  };

  if (!cards.length) return null;
  return (
    <section aria-label="CABIN 근무" className="space-y-2 rounded-xl border border-[#E2E5E9] bg-white p-2.5 sm:p-3">
      <h3 className="text-base font-extrabold text-[#243B5A]">CABIN 근무</h3>
      {message && !editor && <p role="status" className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">{message}</p>}
      {cards.map(card => {
        const mine = notes.filter(note => note.ship === card.shipKey && note.work_date === card.date);
        return (
          <article key={card.key} className="space-y-2 rounded-xl border border-[#E2E5E9] p-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rounded-md bg-[#243B5A] px-2 py-0.5 text-xs font-bold text-white">{card.ship}</span>
              {card.tank && <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-2xs font-semibold text-indigo-700">{card.tank}</span>}
              {card.shift && <span className="rounded-md bg-blue-50 px-2 py-0.5 text-2xs font-bold text-blue-800">{card.date === today ? '' : '어제 '}{card.shift} 근무</span>}
            </div>
            {card.jobs.length ? <ul className="space-y-0.5 text-sm font-bold text-slate-800">{card.jobs.map(job => <li key={job} className="break-words">{job}</li>)}</ul> : <p className="text-xs text-slate-500">등록된 업무 내용이 없습니다.</p>}
            {card.description && <p className="whitespace-pre-wrap break-words text-xs text-slate-600">{card.description}</p>}
            {card.crew.map(group => group.names.length > 0 && (
              <div key={group.label} className="flex flex-wrap items-center gap-1.5">
                <span className="text-2xs font-bold text-slate-500">{group.label} {group.names.length}명</span>
                {group.names.map(name => <button key={name} type="button" aria-label={`${name}님에게 전화 연결`} onClick={() => onCall(name)} className="min-h-8 rounded-full border border-blue-100 bg-blue-50 px-2.5 text-xs font-semibold text-[#243B5A]">{name}</button>)}
              </div>
            ))}
            {mine.length > 0 && <ul aria-label="특이사항" className="space-y-1.5">
              {mine.map(note => (
                <li key={note.id} className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-slate-800">
                  <div className="flex items-center justify-between gap-2 text-2xs text-slate-600">
                    <span><b>{note.author_name}</b> · {noteTime(note.created_at)}{note.notified && <b className="text-amber-800"> · 관리자 전달</b>}</span>
                    {note.author_id === userId && <button type="button" disabled={busy} aria-label="이 특이사항 지우기" onClick={() => void remove(note)} className="min-h-8 px-2 font-bold text-slate-500 underline">지우기</button>}
                  </div>
                  <p className="whitespace-pre-wrap break-words">{note.content}</p>
                </li>
              ))}
            </ul>}
            {card.shift && <button type="button" onClick={() => { setMessage(''); setEditor({ card, text: '', notify: false }); }} className="min-h-12 w-full rounded-lg bg-[#243B5A] text-sm font-bold text-white">특이사항 쓰기</button>}
          </article>
        );
      })}

      {editor && (
        <div className="fixed inset-0 z-[90] flex items-end justify-center bg-slate-900/45 sm:items-center sm:p-3" onClick={() => !busy && setEditor(null)}>
          <div role="dialog" aria-modal="true" aria-label="CABIN 특이사항" onClick={event => event.stopPropagation()} className="w-full max-w-md space-y-3 rounded-t-2xl bg-white p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl sm:rounded-2xl">
            <h3 className="text-base font-bold text-[#243B5A]">CABIN 특이사항 · {[editor.card.ship, editor.card.tank].filter(Boolean).join(' ')}</h3>
            <textarea autoFocus rows={5} maxLength={1000} value={editor.text} aria-label="특이사항 내용" placeholder="근무 중 특이사항을 적어 주세요." onChange={event => setEditor(prev => prev ? { ...prev, text: event.target.value } : prev)} className="w-full rounded-lg border border-slate-300 p-3 text-base outline-none focus:border-slate-500" />
            <label className={`flex min-h-12 cursor-pointer items-center gap-3 rounded-lg border px-3 text-sm font-bold ${editor.notify ? 'border-amber-500 bg-amber-50 text-amber-900' : 'border-slate-300 text-slate-700'}`}>
              <input type="checkbox" checked={editor.notify} onChange={event => setEditor(prev => prev ? { ...prev, notify: event.target.checked } : prev)} className="h-5 w-5 accent-[#243B5A]" />
              관리자에게 전달 (휴대폰 알림)
            </label>
            {message && <p role="alert" className="text-xs font-semibold text-rose-700">{message}</p>}
            <div className="flex gap-2">
              <button type="button" disabled={busy} onClick={() => setEditor(null)} className="min-h-12 flex-1 rounded-lg border border-slate-300 text-sm font-bold text-slate-600">취소</button>
              <button type="button" disabled={busy || !editor.text.trim()} onClick={() => void save()} className="min-h-12 flex-[2] rounded-lg bg-[#243B5A] text-sm font-bold text-white disabled:opacity-40">{busy ? '저장 중...' : editor.notify ? '저장하고 전달' : '저장'}</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
