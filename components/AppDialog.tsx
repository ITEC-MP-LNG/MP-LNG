'use client';

import React, { useCallback, useState } from 'react';
import { DialogCard } from '@/components/TopLayer';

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

  const dialog = (
    <DialogCard
      open={state.open}
      title={state.title}
      message={state.message}
      kind={state.kind}
      confirmLabel={state.confirmLabel}
      danger={state.kind === 'confirm' && state.danger}
      onClose={close}
      onConfirm={() => { const action = state.onConfirm; close(); if (action) action(); }}
    />
  );

  return { alert, confirm, dialog };
}
