'use client';

// 브라우저 기본 select 메뉴 대신 쓰는 앱 공용 선택 메뉴
// - 버튼을 누르면 화면 가운데에 선택 목록이 뜹니다 (업무 화면의 선택 메뉴와 같은 모양).
// - 목록은 TopLayer로 띄우므로 어떤 모달 안에서 열어도 모달보다 앞에 보입니다.

import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { TopLayer } from '@/components/TopLayer';

export type AppSelectOption = { value: string; label: string; disabled?: boolean };

export function AppSelect({
  value,
  options,
  onChange,
  className = '',
  placeholder = '선택해주세요',
  disabled = false,
  ariaLabel = '항목 선택',
}: {
  value: string | number;
  options: AppSelectOption[];
  onChange: (value: string) => void;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const selectedRef = useRef<HTMLButtonElement | null>(null);
  const current = String(value ?? '');
  const selected = options.find((option) => option.value === current);

  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', closeOnEscape);
    // 연도처럼 긴 목록은 현재 값이 보이도록 스크롤
    const timer = window.setTimeout(() => selectedRef.current?.scrollIntoView({ block: 'center' }), 0);
    return () => {
      document.removeEventListener('keydown', closeOnEscape);
      window.clearTimeout(timer);
    };
  }, [open]);

  return (
    <>
      <button
        type="button"
        className={`${className} inline-flex items-center justify-between gap-2 text-left ${disabled ? 'cursor-not-allowed opacity-60' : 'hover:border-[#243B5A]'}`}
        onClick={() => {
          if (!disabled) setOpen(true);
        }}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
      >
        <span className={`min-w-0 flex-1 truncate ${selected ? '' : 'text-[#94A3B8]'}`}>{selected?.label || placeholder}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#64748B]" />
      </button>
      {open && (
        <TopLayer>
          <div className="fixed inset-0 z-[2147482000] flex items-center justify-center bg-slate-900/25 p-4" onClick={(event) => { event.stopPropagation(); setOpen(false); }}>
            <div
              role="dialog"
              aria-modal="true"
              aria-label={ariaLabel}
              onClick={(event) => event.stopPropagation()}
              className="w-full max-w-sm overflow-hidden rounded-2xl border border-[#E2E5E9] bg-white shadow-[0_12px_32px_rgba(15,23,42,0.18)]"
            >
              <div className="flex items-center justify-between gap-3 border-b border-[#E2E5E9] bg-[#F8FAFC] px-4 py-3">
                <span className="text-sm font-bold text-[#243B5A]">{ariaLabel}</span>
                <button type="button" onClick={() => setOpen(false)} className="rounded-lg p-1.5 text-[#64748B] hover:bg-[#E2E8F0]" aria-label="선택 메뉴 닫기">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="max-h-[60dvh] overflow-y-auto p-2">
                {options.map((option) => {
                  const active = option.value === current;
                  return (
                    <button
                      key={option.value}
                      ref={active ? selectedRef : undefined}
                      type="button"
                      disabled={option.disabled}
                      onClick={() => {
                        onChange(option.value);
                        setOpen(false);
                      }}
                      className={`mb-1 flex w-full items-center justify-between gap-3 rounded-lg px-3 py-3 text-left text-sm transition-colors last:mb-0 disabled:opacity-40 ${
                        active ? 'bg-[#243B5A] font-bold text-white' : 'text-[#1F2937] hover:bg-[#F5F6F8]'
                      }`}
                    >
                      <span className="min-w-0 break-words">{option.label}</span>
                      {active && <span aria-hidden="true" className="shrink-0">✓</span>}
                    </button>
                  );
                })}
                {options.length === 0 && <p className="px-3 py-4 text-center text-xs text-[#64748B]">선택 가능한 항목이 없습니다.</p>}
              </div>
            </div>
          </div>
        </TopLayer>
      )}
    </>
  );
}

/** 달력의 연도·월 선택에 쓰는 목록 */
export const YEAR_OPTIONS: AppSelectOption[] = Array.from(
  { length: Math.max(80, new Date().getFullYear() - 1960 + 21) },
  (_, index) => 1960 + index
).map((year) => ({ value: String(year), label: `${year}년` }));

export const MONTH_OPTIONS: AppSelectOption[] = Array.from({ length: 12 }, (_, month) => ({ value: String(month), label: `${month + 1}월` }));
