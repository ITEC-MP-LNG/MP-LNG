'use client';

// 공용 날짜 선택: 직접 입력(YYYY-MM-DD 또는 8자리) + 달력 팝업. 자재·소모품 사용량·교육·인사관리·자격증 화면이 같이 씁니다.
import { useEffect, useRef, useState } from 'react';
import { isInTopLayer } from '@/components/TopLayer';
import { AppSelect, YEAR_OPTIONS, MONTH_OPTIONS } from '@/components/AppSelect';
import { Calendar as CalendarIcon, CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';

export default function CalendarDatePicker({
  value,
  onChange,
  soft = false,
  className = soft ? 'w-full p-2 bg-[#F5F6F8] border border-[#E2E5E9] rounded-lg text-xs text-[#1F2937] focus:bg-white focus:border-[#243B5A] outline-none' : 'w-full px-2.5 py-1.5 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-[#1F2937]',
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  className?: string;
  label?: string;
  /** 인사관리·자격증 화면의 연한 모양 */
  soft?: boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const initialDate = value && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1, Number(value.slice(8, 10)))
    : new Date();
  const [viewYear, setViewYear] = useState(initialDate.getFullYear());
  const [viewMonth, setViewMonth] = useState(initialDate.getMonth());
  const [inputText, setInputText] = useState(value || '');
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => setInputText(value || ''), [value]);
  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (event: MouseEvent | TouchEvent) => {
      if (isInTopLayer(event.target)) return; // 알림·선택 메뉴(맨 앞 레이어) 안의 클릭은 바깥으로 보지 않음
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setIsOpen(false);
    };
    const handleEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setIsOpen(false); };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isOpen]);

  const moveMonth = (amount: number) => {
    const next = new Date(viewYear, viewMonth + amount, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const firstDay = new Date(viewYear, viewMonth, 1).getDay();
  const selected = value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const commitTypedDate = () => {
    const trimmed = inputText.trim();
    if (!trimmed) { onChange(''); setInputText(''); return; }
    const normalizedInput = /^\d{8}$/.test(trimmed) ? `${trimmed.slice(0, 4)}-${trimmed.slice(4, 6)}-${trimmed.slice(6, 8)}` : trimmed;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(normalizedInput);
    if (match) {
      const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
      const candidate = new Date(year, month - 1, day);
      if (candidate.getFullYear() === year && candidate.getMonth() === month - 1 && candidate.getDate() === day) {
        onChange(normalizedInput); setInputText(normalizedInput); return;
      }
    }
    setInputText(value || '');
  };
  const chooseDate = (day: number) => {
    const nextValue = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    onChange(nextValue); setInputText(nextValue); setIsOpen(false);
  };

  return (
    <div ref={rootRef} className={`relative w-full min-w-0 ${soft ? '' : 'space-y-1'}`}>
      {label && <label className="block text-[11px] font-semibold text-[#1F2937]">{label}</label>}
      <div className="flex min-w-0 items-center gap-1">
        <input type="text" inputMode="numeric" value={inputText}
          onChange={event => setInputText(event.target.value)} onBlur={commitTypedDate}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); commitTypedDate(); } }}
          placeholder="YYYY-MM-DD 직접 입력" aria-label={label ? `${label} 날짜 직접 입력 (YYYY-MM-DD)` : '날짜 직접 입력 (YYYY-MM-DD)'}
          className={`${className} min-w-0 flex-1`} />
        <button type="button" onClick={() => {
          if (!isOpen) {
            const current = selected ? new Date(Number(selected.slice(0, 4)), Number(selected.slice(5, 7)) - 1, Number(selected.slice(8, 10))) : new Date();
            setViewYear(current.getFullYear()); setViewMonth(current.getMonth());
          }
          setIsOpen(open => !open);
        }} className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#E2E5E9] transition-colors ${soft ? 'bg-[#F5F6F8] text-[#64748B] hover:bg-[#EEF2F7]' : 'bg-white text-[#243B5A] hover:bg-[#F5F6F8]'}`} aria-label="달력 열기" aria-haspopup="dialog" aria-expanded={isOpen}>
          {soft ? <CalendarDays size={16} /> : <CalendarIcon className="h-4 w-4" />}
        </button>
      </div>
      {isOpen && <div className={`fixed inset-0 z-[9999] flex items-center justify-center p-4 ${soft ? 'bg-black/10' : 'bg-slate-900/25'}`} onClick={() => setIsOpen(false)}>
        <div role="dialog" aria-modal="true" aria-label="날짜 선택" onClick={event => event.stopPropagation()}
          className="relative max-h-[calc(100dvh-32px)] w-[min(320px,calc(100vw-32px))] overflow-y-auto rounded-2xl border border-[#E2E5E9] bg-white p-3 text-[#1F2937] shadow-[0_12px_32px_rgba(15,23,42,0.18)]">
          <div className="mb-3 flex items-center justify-between gap-2">
            <button type="button" onClick={() => moveMonth(-1)} aria-label="이전 달" className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E2E5E9] bg-[#F8FAFC] text-[#243B5A] hover:bg-[#EEF2F7]"><ChevronLeft className="h-4 w-4" /></button>
            <div className="flex min-w-0 items-center gap-1">
              <AppSelect ariaLabel="연도 선택" value={viewYear} onChange={(v) => setViewYear(Number(v))} options={YEAR_OPTIONS} className="max-w-[112px] rounded-lg border border-[#E2E5E9] bg-[#F8FAFC] px-2 py-1.5 text-sm font-bold text-[#243B5A] outline-none focus:border-[#243B5A]" />
              <AppSelect ariaLabel="월 선택" value={viewMonth} onChange={(v) => setViewMonth(Number(v))} options={MONTH_OPTIONS} className="rounded-lg border border-[#E2E5E9] bg-[#F8FAFC] px-2 py-1.5 text-sm font-bold text-[#243B5A] outline-none focus:border-[#243B5A]" />
            </div>
            <button type="button" onClick={() => moveMonth(1)} aria-label="다음 달" className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E2E5E9] bg-[#F8FAFC] text-[#243B5A] hover:bg-[#EEF2F7]"><ChevronRight className="h-4 w-4" /></button>
          </div>
          <div className="grid grid-cols-7 gap-1 text-center">
            {['일', '월', '화', '수', '목', '금', '토'].map((day, index) => <div key={day} className={`py-1 text-[11px] font-semibold ${index === 0 ? 'text-[#DC2626]' : index === 6 ? 'text-[#2563EB]' : 'text-[#64748B]'}`}>{day}</div>)}
            {Array.from({ length: firstDay }, (_, index) => <div key={`empty-${index}`} />)}
            {Array.from({ length: daysInMonth }, (_, index) => {
              const day = index + 1;
              const dateKey = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
              const isSelected = dateKey === selected, isToday = dateKey === today, weekday = new Date(viewYear, viewMonth, day).getDay();
              return <button key={dateKey} type="button" onClick={() => chooseDate(day)} aria-pressed={isSelected} className={`h-9 rounded-lg text-xs transition-colors ${isSelected ? 'bg-[#243B5A] font-bold text-white shadow-sm' : isToday ? 'border border-[#243B5A] font-bold text-[#243B5A]' : `hover:bg-[#EEF2F7] ${weekday === 0 ? 'text-[#DC2626]' : weekday === 6 ? 'text-[#2563EB]' : 'text-[#1F2937]'}`}`}>{day}</button>;
            })}
          </div>
          <div className="mt-3 flex items-center justify-between border-t border-[#E2E5E9] pt-2">
            <button type="button" onClick={() => { const date = today; setViewYear(now.getFullYear()); setViewMonth(now.getMonth()); onChange(date); setInputText(date); setIsOpen(false); }} className="rounded-lg px-3 py-2 text-xs font-semibold text-[#243B5A] hover:bg-[#F5F6F8]">오늘</button>
            <div className="flex items-center gap-1">
              {selected && <button type="button" onClick={() => { onChange(''); setInputText(''); setIsOpen(false); }} className="rounded-lg px-3 py-2 text-xs font-semibold text-[#64748B] hover:bg-[#F5F6F8]">{soft ? '날짜 지우기' : '지우기'}</button>}
              <button type="button" onClick={() => setIsOpen(false)} className="rounded-lg bg-[#243B5A] px-3 py-2 text-xs font-semibold text-white hover:bg-[#1B2F49]">닫기</button>
            </div>
          </div>
        </div>
      </div>}
    </div>
  );
}
