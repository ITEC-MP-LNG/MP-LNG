'use client';

import React, { useCallback, useState } from 'react';
import { X } from 'lucide-react';

type DialogState = {
  open: boolean;
  title: string;
  message: string;
  kind: 'alert' | 'confirm';
  confirmLabel: string;
  danger: boolean;
  onConfirm?: () => void;
};

const CLOSED: DialogState = { open: false, title: '', message: '', kind: 'alert', confirmLabel: '확인', danger: false };

/**
 * 브라우저 기본 alert/confirm 대신 사용하는 앱 공용 알림창 (업무 화면의 알림창과 동일한 스타일).
 * 사용: const { alert, confirm, dialog } = useAppDialog();  → JSX 안에 {dialog} 한 번 배치
 */
export function useAppDialog() {
  const [state, setState] = useState<DialogState>(CLOSED);

  const alert = useCallback((title: string, message: string = '') => {
    setState({ ...CLOSED, open: true, title, message, kind: 'alert' });
  }, []);

  const confirm = useCallback((title: string, message: string, onConfirm: () => void, options?: { confirmLabel?: string; danger?: boolean }) => {
    setState({ ...CLOSED, open: true, title, message, kind: 'confirm', onConfirm, confirmLabel: options?.confirmLabel || '확인', danger: options?.danger ?? true });
  }, []);

  const close = useCallback(() => setState((prev) => ({ ...prev, open: false })), []);

  const dialog = state.open ? (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/25 p-4" onClick={close}>
      <div role="alertdialog" aria-modal="true" aria-label={state.title} onClick={(event) => event.stopPropagation()} className="bg-white rounded-2xl max-w-sm w-full p-4 shadow-[0_12px_32px_rgba(15,23,42,0.18)] space-y-3 border border-[#E2E5E9]">
        <div className="flex items-center justify-between border-b border-[#E2E5E9] pb-2">
          <h3 className="text-sm font-bold text-[#243B5A]">{state.title}</h3>
          <button type="button" onClick={close} aria-label="닫기" className="p-1 text-[#64748B] hover:bg-[#F5F6F8] rounded-lg"><X className="h-4 w-4" /></button>
        </div>
        {state.message && <p className="text-xs text-[#1F2937] leading-relaxed whitespace-pre-line">{state.message}</p>}
        <div className="flex justify-end space-x-2 pt-2 border-t border-[#E2E5E9] text-xs">
          {state.kind === 'confirm' ? (
            <>
              <button type="button" onClick={close} className="px-3 py-1.5 border rounded-lg font-semibold hover:bg-[#F5F6F8]">취소</button>
              <button
                type="button"
                onClick={() => { const action = state.onConfirm; close(); if (action) action(); }}
                className={`px-3 py-1.5 text-white rounded-lg font-semibold transition-colors ${state.danger ? 'bg-red-600 hover:bg-red-700' : 'bg-[#243B5A] hover:bg-[#1B2F49]'}`}
              >
                {state.confirmLabel}
              </button>
            </>
          ) : (
            <button type="button" onClick={close} className="px-4 py-1.5 bg-[#243B5A] text-white rounded-lg font-semibold hover:bg-[#1B2F49] transition-colors">확인</button>
          )}
        </div>
      </div>
    </div>
  ) : null;

  return { alert, confirm, dialog };
}
