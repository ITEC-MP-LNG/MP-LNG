'use client';

// 알림·확인·종료 팝업을 화면 맨 앞에 띄우기 위한 공용 레이어
// - TopLayer: 내용을 document.body 바로 아래로 옮겨(포털) 어떤 모달·AI 창보다도 위에 그립니다.
// - DialogCard: 앱 공용 알림창 모양 (관리자·직원 화면 모두 같은 스타일)

import React, { useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

/** 바깥 클릭 감지에서 TopLayer 안의 클릭은 제외할 때 사용 */
export function isInTopLayer(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('[data-top-layer]');
}

/** 알림·확인 팝업 전용 z-index (다른 모달·선택 메뉴보다 항상 위) */
export const TOP_LAYER_CLASS = 'z-[2147483000]';

const noopSubscribe = () => () => {};

export function TopLayer({ children }: { children: React.ReactNode }) {
  // 서버 렌더링 때는 document가 없으므로, 브라우저에서만 포털을 엽니다.
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);
  if (!mounted) return null;
  // data-top-layer: 다른 메뉴의 '바깥 클릭 시 닫기'가 이 안의 클릭을 바깥으로 보지 않도록 표시합니다.
  return createPortal(<div data-top-layer="">{children}</div>, document.body);
}

type Tone = 'default' | 'danger' | 'success' | 'warning';

const TITLE_COLOR: Record<Tone, string> = {
  default: 'text-[#243B5A]',
  danger: 'text-red-700',
  success: 'text-emerald-700',
  warning: 'text-amber-700',
};

export type DialogCardProps = {
  open: boolean;
  title: string;
  message?: React.ReactNode;
  /** 'alert' = 확인 버튼 하나, 'confirm' = 취소 + 확인 */
  kind?: 'alert' | 'confirm';
  tone?: Tone;
  confirmLabel?: string;
  cancelLabel?: string;
  /** 확인 버튼을 빨간색(삭제 등)으로 */
  danger?: boolean;
  busy?: boolean;
  onConfirm?: () => void;
  onClose: () => void;
  /** 바깥(어두운 배경)을 눌러 닫을지 여부 (기본: 닫힘) */
  closeOnBackdrop?: boolean;
  /** 취소와 확인 사이에 넣을 추가 버튼 (예: 내려받기) */
  extraAction?: { label: string; onClick: () => void };
  children?: React.ReactNode;
};

export function DialogCard({
  open,
  title,
  message,
  kind = 'alert',
  tone = 'default',
  confirmLabel = '확인',
  cancelLabel = '취소',
  danger = false,
  busy = false,
  onConfirm,
  onClose,
  closeOnBackdrop = true,
  extraAction,
  children,
}: DialogCardProps) {
  if (!open) return null;
  const handleConfirm = () => {
    if (busy) return;
    if (onConfirm) onConfirm();
    else onClose();
  };
  return (
    <TopLayer>
      <div
        className={`fixed inset-0 ${TOP_LAYER_CLASS} flex items-center justify-center bg-slate-900/40 p-4`}
        onClick={(event) => { event.stopPropagation(); if (closeOnBackdrop && !busy) onClose(); }}
      >
        <div
          role="alertdialog"
          aria-modal="true"
          aria-label={title}
          onClick={(event) => event.stopPropagation()}
          className="w-full max-w-sm space-y-3 rounded-2xl border border-[#E2E5E9] bg-white p-4 shadow-[0_12px_32px_rgba(15,23,42,0.18)]"
        >
          <div className="flex items-center justify-between border-b border-[#E2E5E9] pb-2">
            <h3 className={`text-sm font-bold ${TITLE_COLOR[tone]}`}>{title}</h3>
            <button
              type="button"
              onClick={busy ? undefined : onClose}
              aria-label="닫기"
              className="rounded-lg p-1 text-[#64748B] hover:bg-[#F5F6F8]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {message ? (
            <div className="whitespace-pre-line text-xs leading-relaxed text-[#1F2937]">{message}</div>
          ) : null}
          {children}
          <div className="flex justify-end gap-2 border-t border-[#E2E5E9] pt-2 text-xs">
            {kind === 'confirm' && (
              <button
                type="button"
                onClick={onClose}
                disabled={busy}
                className="rounded-lg border border-[#E2E5E9] px-3 py-1.5 font-semibold text-[#1F2937] hover:bg-[#F5F6F8] disabled:opacity-50"
              >
                {cancelLabel}
              </button>
            )}
            {extraAction && (
              <button
                type="button"
                onClick={extraAction.onClick}
                disabled={busy}
                className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-60"
              >
                {extraAction.label}
              </button>
            )}
            <button
              type="button"
              onClick={handleConfirm}
              disabled={busy}
              className={`rounded-lg px-4 py-1.5 font-semibold text-white transition-colors disabled:opacity-60 ${
                danger ? 'bg-red-600 hover:bg-red-700' : 'bg-[#243B5A] hover:bg-[#1B2F49]'
              }`}
            >
              {busy ? '처리 중…' : confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </TopLayer>
  );
}

/** 문구로 알림 색을 고릅니다 (실패·오류 = 빨강, 안내·제한 = 주황, 완료 = 초록) */
export function guessTone(message: unknown): Tone {
  const text = typeof message === 'string' ? message : '';
  if (/실패|오류|에러|error/i.test(text)) return 'danger';
  if (/없습니다|없어|없음|필요|입력해|선택해|확인해|이상이어야|만\s.*수 있습니다|권한/.test(text)) return 'warning';
  if (/완료|되었습니다|했습니다|저장/.test(text)) return 'success';
  return 'default';
}

/** 잠깐 떴다 사라지는 안내(토스트). 화면 위쪽에, 모든 창보다 앞에 표시합니다. */
export function TopNotice({
  message,
  tone = 'default',
  onClose,
}: {
  message: React.ReactNode;
  tone?: Tone | 'auto';
  onClose?: () => void;
}) {
  if (!message) return null;
  if (tone === 'auto') tone = guessTone(message);
  const dot =
    tone === 'success' ? 'bg-emerald-600' : tone === 'danger' ? 'bg-rose-600' : tone === 'warning' ? 'bg-amber-500' : 'bg-[#64748B]';
  const border =
    tone === 'success' ? 'border-emerald-200' : tone === 'danger' ? 'border-rose-200' : tone === 'warning' ? 'border-amber-200' : 'border-[#CBD5E1]';
  const mark = tone === 'success' ? '✓' : tone === 'default' ? 'i' : '!';
  return (
    <TopLayer>
      <div className={`pointer-events-none fixed inset-x-3 top-3 ${TOP_LAYER_CLASS} flex justify-center pt-[env(safe-area-inset-top)] sm:inset-x-auto sm:right-5 sm:top-5`}>
        <div role="status" aria-live="polite" className={`pointer-events-auto w-full overflow-hidden rounded-xl border bg-white shadow-[0_12px_32px_rgba(15,23,42,0.16)] sm:w-[min(92vw,420px)] ${border}`}>
          <div className="flex items-center justify-between bg-[#243B5A] px-3.5 py-2">
            <span className="text-[11px] font-bold tracking-wide text-white">현장관리 알림</span>
            {onClose && (
              <button type="button" onClick={onClose} aria-label="알림 닫기" className="rounded-md px-1.5 text-lg leading-none text-white/80 hover:bg-white/10 hover:text-white">
                ×
              </button>
            )}
          </div>
          <div className="flex items-start gap-3 px-4 py-3">
            <div className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-extrabold text-white ${dot}`}>{mark}</div>
            <div className="min-w-0 flex-1 whitespace-pre-line break-words pt-0.5 text-sm font-medium leading-5 text-[#1F2937]">{message}</div>
          </div>
        </div>
      </div>
    </TopLayer>
  );
}
