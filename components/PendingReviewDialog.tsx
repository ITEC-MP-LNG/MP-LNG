'use client';

// 관리자 확인 대기: 직원이 완료했지만 아직 확인하지 않은 업무를 날짜와 상관없이 모아 보여주고 한꺼번에 확인합니다.
import { useState } from 'react';
import { X } from 'lucide-react';

export type PendingTask = { id: string; title: string; start_date: string; category?: string | null; cargo_hold?: string | null; time_slot?: string | null; assigned_names?: string[] | null; remarks?: string | null; photo_paths?: string[] | null };

export default function PendingReviewDialog<T extends PendingTask>({ tasks, onClose, onConfirm }: {
  tasks: T[];
  onClose: () => void;
  /** 확인 처리. 진행 수를 알려주면 버튼에 표시합니다. */
  onConfirm: (tasks: T[], onProgress: (done: number) => void) => Promise<void>;
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<number | null>(null);
  const busy = progress !== null;
  const sorted = [...tasks].sort((a, b) => b.start_date.localeCompare(a.start_date));
  const dates = Array.from(new Set(sorted.map(task => task.start_date)));
  const chosen = sorted.filter(task => picked.has(task.id));
  const set = (ids: string[], on: boolean) => setPicked(prev => { const next = new Set(prev); ids.forEach(id => (on ? next.add(id) : next.delete(id))); return next; });
  const all = sorted.map(task => task.id);
  const allOn = all.length > 0 && chosen.length === all.length;

  const confirm = async () => {
    setProgress(0);
    try {
      await onConfirm(chosen, setProgress);
      setPicked(new Set());
    } finally {
      setProgress(null);
    }
  };

  return (
    <div className="fixed inset-0 z-[65] flex items-end justify-center bg-slate-900/40 sm:items-center sm:p-4" onClick={() => !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="확인 대기 업무" onClick={event => event.stopPropagation()} className="flex max-h-[92dvh] w-full max-w-lg flex-col rounded-t-2xl bg-white text-[#1F2937] shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-[#E2E5E9] px-4 py-2">
          <h3 className="text-sm font-bold text-[#243B5A]">확인 대기 업무 {tasks.length}건</h3>
          <button type="button" aria-label="닫기" disabled={busy} onClick={onClose} className="flex h-11 w-11 items-center justify-center"><X className="h-5 w-5" /></button>
        </div>
        <div className="flex items-center justify-between gap-2 border-b border-[#E2E5E9] bg-[#F8FAFC] px-4 py-1">
          <p className="text-2xs text-[#64748B]">확인하면 완료이력으로 옮기고, 첨부 사진과 안전 확인 기록은 정리됩니다.</p>
          <label className="flex min-h-11 shrink-0 items-center gap-2 text-xs font-bold text-[#243B5A]"><input type="checkbox" checked={allOn} disabled={busy} onChange={event => set(all, event.target.checked)} className="h-4 w-4 accent-[#243B5A]" />전체 선택</label>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
          {!tasks.length && <p className="py-10 text-center text-xs text-[#64748B]">확인할 업무가 없습니다.</p>}
          {dates.map(date => (
            <section key={date} aria-label={date} className="space-y-1.5">
              <h4 className="text-xs font-bold text-[#64748B]">{date}</h4>
              {sorted.filter(task => task.start_date === date).map(task => (
                <label key={task.id} className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 ${picked.has(task.id) ? 'border-[#243B5A] bg-[#EEF4FB]' : 'border-[#E2E5E9] bg-white'}`}>
                  <input type="checkbox" checked={picked.has(task.id)} disabled={busy} onChange={event => set([task.id], event.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-[#243B5A]" />
                  <span className="min-w-0 flex-1 space-y-0.5">
                    <span className="block text-2xs font-semibold text-[#64748B]">{[task.category || '호선 미지정', task.cargo_hold, String(task.time_slot || '').split('(')[0]].filter(Boolean).join(' · ')}{(task.photo_paths || []).length > 0 && ` · 사진 ${task.photo_paths!.length}`}</span>
                    <span className="block break-words text-sm font-bold">{task.title}</span>
                    <span className="block text-2xs text-[#64748B]">{(task.assigned_names || []).join(', ') || '인원 미지정'}</span>
                    {task.remarks && <span className="block whitespace-pre-wrap break-words rounded-lg bg-[#F5F6F8] px-2 py-1.5 text-xs text-[#475569]">{task.remarks}</span>}
                  </span>
                </label>
              ))}
            </section>
          ))}
        </div>
        <div className="border-t border-[#E2E5E9] p-3 pb-[calc(12px+env(safe-area-inset-bottom))]">
          <button type="button" disabled={busy || !chosen.length} onClick={() => void confirm()} className="min-h-11 w-full rounded-lg bg-[#243B5A] text-sm font-bold text-white disabled:opacity-40">
            {busy ? `처리 중... ${progress}/${chosen.length}` : chosen.length ? `선택한 ${chosen.length}건 확인 처리` : '확인할 업무를 선택하세요'}
          </button>
        </div>
      </div>
    </div>
  );
}
