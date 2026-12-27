'use client';

// ─────────────────────────────────────────────────────────────
// 비고 전달 / 삭제 업무 휴지통 공통 모듈
//  - 관리자 화면(WorkManagement.tsx)과 직원 화면(WorkManagementEmployee.tsx)이 함께 사용합니다.
//  - 필요한 테이블: remark_transfers, task_trash (SQL 파일 참고)
// ─────────────────────────────────────────────────────────────

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAppDialog } from '@/components/AppDialog';
import { AppSelect } from '@/components/AppSelect';
import { supabase } from '@/lib/supabase';
import { forwardRemark, listTaskTrash, purgeTaskFromTrash, restoreTaskFromTrash } from '@/lib/tasksApi';

// 업무 등록 칩 기본값 (관리자가 칩을 편집해 DB에 저장하면 DB 목록이 이 기본값을 대신합니다)
export const DEFAULT_TASK_TITLES = ['정기 점검', '압력 점검', '가스 측정', '누설 점검', '자재 운반', '장비 설치/철거'];
export const DEFAULT_CABIN_TITLES = ['Cabin 정기 점검', 'Cabin 근무'];
export const DEFAULT_CARGO_HOLDS = ['DF', 'TK1', 'TK2', 'TK3', 'TK4', 'C/D1', 'C/D2', 'C/D3', 'C/D4', 'C/D5'];

export const TRANSFER_EXPIRE_DAYS = 30; // 전달 후 이 기간 안에 쓰이지 않으면 자동 정리
export const TRASH_KEEP_DAYS = 14;      // 삭제한 업무를 휴지통에 보관하는 기간

const DAY_MS = 24 * 60 * 60 * 1000;
const CHIP_SEED = '__seeded__';

// taskIds: 이미 등록된 예정 업무(바로 전달) / titles·holds: 아직 등록되지 않은 업무(대기해 두었다가 등록할 때 안내)
export type TransferDraft = { enabled: boolean; titles: string[]; holds: string[]; taskIds: string[] };
export const EMPTY_TRANSFER_DRAFT: TransferDraft = { enabled: false, titles: [], holds: [], taskIds: [] };
export const hasTransferTarget = (draft: TransferDraft) => draft.enabled && (draft.taskIds.length > 0 || draft.titles.length > 0);

export const UPCOMING_DAYS = 14; // 예정 업무로 보여주는 기간
export type UpcomingTask = { id: string; title: string; category: string | null; cargo_hold: string | null; start_date: string };

export type RemarkTransfer = {
  id: string;
  category: string | null;
  target_title: string;
  target_cargo_hold: string | null;
  content: string;
  author_name: string | null;
  source_task_id: string | null;
  source_title: string | null;
  source_cargo_hold: string | null;
  created_at: string;
};

type TransferSource = { id?: string; title: string; category?: string | null; cargo_hold?: string | null };
type TransferAuthor = { id?: string | null; name?: string | null };

const norm = (value?: string | null) => String(value || '').trim().toLowerCase();

const shortDate = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getMonth() + 1}/${d.getDate()}`;
};

// ── 칩 목록(업무명/화물창): 5분간 메모리에 보관해 DB 호출을 줄입니다 ──
let chipCache: { at: number; titles: string[]; holds: string[] } | null = null;

async function loadChipLists(): Promise<{ titles: string[]; holds: string[] }> {
  if (chipCache && Date.now() - chipCache.at < 5 * 60 * 1000) return chipCache;
  let titles = DEFAULT_TASK_TITLES;
  let holds = DEFAULT_CARGO_HOLDS;
  try {
    const { data, error } = await supabase
      .from('task_chip_options')
      .select('kind, label, sort_order')
      .in('kind', ['title', 'cargo_hold'])
      .order('sort_order', { ascending: true });
    if (!error && data) {
      const rows = data as { kind: string; label: string; sort_order: number }[];
      const pick = (kind: string, defaults: string[]) => {
        const list = rows.filter(r => r.kind === kind);
        if (list.length === 0) return defaults;
        return list.filter(r => r.label !== CHIP_SEED).map(r => r.label);
      };
      titles = pick('title', DEFAULT_TASK_TITLES);
      holds = pick('cargo_hold', DEFAULT_CARGO_HOLDS);
    }
  } catch {
    // 조회 실패 시 기본 칩 사용
  }
  chipCache = { at: Date.now(), titles, holds };
  return chipCache;
}

const koreaDate = (offset = 0) => new Date(Date.now() + 9 * 3600_000 + offset * DAY_MS).toISOString().slice(0, 10);

/** 오늘부터 2주 안의 완료되지 않은 일일업무 (전달을 체크했을 때만 한 번 조회) */
async function fetchUpcomingTasks(): Promise<UpcomingTask[]> {
  const { data, error } = await supabase
    .from('tasks')
    .select('id, title, category, cargo_hold, start_date')
    .eq('task_type', 'DAILY')
    .neq('status', 'COMPLETED')
    .gte('start_date', koreaDate())
    .lte('start_date', koreaDate(UPCOMING_DAYS))
    .order('start_date', { ascending: true })
    .limit(200);
  if (error) throw error;
  return (data || []) as UpcomingTask[];
}

const taskLabel = (task: UpcomingTask, withShip: boolean) =>
  [`${Number(task.start_date.slice(5, 7))}/${Number(task.start_date.slice(8, 10))}`, withShip ? task.category : '', task.cargo_hold, task.title].filter(Boolean).join(' ');

export const buildTransferTargets = (draft: TransferDraft) => {
  if (!draft.enabled || draft.titles.length === 0) return [] as { title: string; hold: string | null }[];
  const holds: (string | null)[] = draft.holds.length > 0 ? draft.holds : [null];
  return draft.titles.flatMap(title => holds.map(hold => ({ title, hold })));
};

// ── 비고 전달 저장 ──
export async function saveRemarkTransfer(
  draft: TransferDraft,
  remarks: string,
  source: TransferSource,
  author: TransferAuthor,
): Promise<{ count: number; error: string; forwarded: number; rows: any[] }> {
  const content = remarks.trim();
  const targets = buildTransferTargets(draft);
  // 이미 등록된 업무를 골랐으면 그 업무 내용에 바로 넣습니다.
  let rowsForwarded: any[] = [];
  if (draft.enabled && draft.taskIds.length > 0 && content && source.id) {
    const { data, error } = await forwardRemark({ sourceId: source.id, taskIds: draft.taskIds });
    if (error) return { count: 0, error: error.message, forwarded: 0, rows: [] };
    rowsForwarded = data;
  }
  const done = { forwarded: rowsForwarded.length, rows: rowsForwarded };
  // '전달'만 체크하고 업무를 고르지 않았거나 비고가 비어 있으면 비고에만 남깁니다.
  if (targets.length === 0 || !content) return { count: done.forwarded, error: '', ...done };
  const rows = targets.map(target => ({
    category: source.category || null,
    target_title: target.title,
    target_cargo_hold: target.hold,
    content,
    author_id: author.id ? String(author.id) : null,
    author_name: author.name || null,
    source_task_id: source.id || null,
    source_title: source.title || null,
    source_cargo_hold: source.cargo_hold || null,
  }));
  const { error } = await supabase.from('remark_transfers').insert(rows);
  if (error) return { count: done.forwarded, error: error.message, ...done };
  return { count: rows.length + done.forwarded, error: '', ...done };
}

// ── 등록 화면: 받을 수 있는 전달 목록 조회 (오래된 것은 함께 정리) ──
export async function fetchPendingTransfers(): Promise<RemarkTransfer[]> {
  const { data, error } = await supabase
    .from('remark_transfers')
    .select('id, category, target_title, target_cargo_hold, content, author_name, source_task_id, source_title, source_cargo_hold, created_at')
    .order('created_at', { ascending: true })
    .limit(200);
  if (error || !data) return [];
  const cutoff = Date.now() - TRANSFER_EXPIRE_DAYS * DAY_MS;
  const fresh: RemarkTransfer[] = [];
  const staleIds: string[] = [];
  (data as RemarkTransfer[]).forEach(row => {
    if (new Date(row.created_at).getTime() < cutoff) staleIds.push(row.id);
    else fresh.push(row);
  });
  if (staleIds.length > 0) await supabase.from('remark_transfers').delete().in('id', staleIds);
  return fresh;
}

// 호선이 같고(전달에 호선이 없으면 무시) 업무명이 같고 화물창이 같은(지정한 경우) 전달만 찾습니다.
export const matchTransfers = (
  list: RemarkTransfer[],
  form: { title: string; category: string; cargo_hold: string },
) => {
  const title = norm(form.title);
  if (!title) return [] as RemarkTransfer[];
  return list.filter(item =>
    norm(item.target_title) === title &&
    (!item.category || norm(item.category) === norm(form.category)) &&
    (!item.target_cargo_hold || norm(item.target_cargo_hold) === norm(form.cargo_hold)),
  );
};

export const formatTransferBlock = (items: RemarkTransfer[]) =>
  items.map(item => {
    const from = [item.source_cargo_hold, item.source_title].filter(Boolean).join(' ');
    const head = `[전달 ${shortDate(item.created_at)} ${item.author_name || '작성자 미상'}${from ? ` · ${from}` : ''}]`;
    return `${head}\n${item.content.trim()}`;
  }).join('\n\n');

// ── 비고 입력창 아래에 붙이는 '전달' 선택 영역 ──
export function RemarkTransferPicker({
  sourceTitle,
  source,
  onChange,
}: {
  sourceTitle?: string;
  /** 비고를 쓰는 업무: 같은 호선의 예정 업무를 찾는 데 씁니다. */
  source?: { id: string; category?: string | null; cargo_hold?: string | null };
  onChange: (draft: TransferDraft) => void;
}) {
  const [enabled, setEnabled] = useState(false);
  const [titles, setTitles] = useState<string[]>([]);
  const [holds, setHolds] = useState<string[]>([]);
  const [titleOptions, setTitleOptions] = useState<string[]>([]);
  const [holdOptions, setHoldOptions] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [upcoming, setUpcoming] = useState<UpcomingTask[]>([]);
  const [upcomingError, setUpcomingError] = useState(false);
  const [taskIds, setTaskIds] = useState<string[]>([]);
  const [showAllShips, setShowAllShips] = useState(false);
  const [showChips, setShowChips] = useState(false);
  const loadedRef = useRef(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // 창이 열릴 때마다 이전 선택을 비웁니다.
  useEffect(() => {
    onChangeRef.current(EMPTY_TRANSFER_DRAFT);
  }, []);

  useEffect(() => {
    onChangeRef.current({ enabled, titles, holds, taskIds });
  }, [enabled, titles, holds, taskIds]);

  // 체크했을 때 처음 한 번만 칩 목록을 불러옵니다.
  useEffect(() => {
    if (!enabled || loadedRef.current) return;
    loadedRef.current = true;
    setLoading(true);
    void Promise.all([
      loadChipLists(),
      fetchUpcomingTasks().catch(() => { setUpcomingError(true); return [] as UpcomingTask[]; }),
    ]).then(([lists, list]) => {
      setTitleOptions(lists.titles);
      setHoldOptions(lists.holds);
      const others = list.filter(task => task.id !== source?.id);
      setUpcoming(others);
      // 같은 호선의 예정 업무가 없을 때만 업무명 칩을 펼치고 같은 업무명을 골라 둡니다.
      if (!others.some(task => norm(task.category) === norm(source?.category))) {
        setShowChips(true);
        const same = String(sourceTitle || '').trim();
        if (same && lists.titles.includes(same)) setTitles(prev => (prev.length ? prev : [same]));
      }
      setLoading(false);
    });
  }, [enabled, sourceTitle, source?.id, source?.category]);

  const sameShip = upcoming.filter(task => norm(task.category) === norm(source?.category));
  const shipCount = upcoming.length - sameShip.length;
  const visibleTasks = (showAllShips ? upcoming : sameShip.length ? sameShip : upcoming.filter(task => taskIds.includes(task.id)));
  const pickedTasks = upcoming.filter(task => taskIds.includes(task.id));

  const toggle = (list: string[], setList: (next: string[]) => void, value: string) => {
    setList(list.includes(value) ? list.filter(item => item !== value) : [...list, value]);
  };

  const targets = useMemo(() => buildTransferTargets({ enabled, titles, holds, taskIds: [] }), [enabled, titles, holds]);

  const chipClass = (active: boolean) =>
    `rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
      active ? 'border-[#243B5A] bg-[#243B5A] text-white' : 'border-[#D7DEE8] bg-white text-[#475569] hover:bg-[#F5F6F8]'
    }`;

  return (
    <div className="rounded-xl border border-[#E2E5E9] bg-[#FCFCFD] p-3 space-y-2">
      <label className="flex cursor-pointer items-center gap-2 text-xs font-bold text-[#243B5A]">
        <input
          type="checkbox"
          checked={enabled}
          onChange={event => setEnabled(event.target.checked)}
          className="h-4 w-4 accent-[#243B5A]"
        />
        다음 업무로 전달
      </label>

      {enabled && (
        <div className="space-y-2">
          {loading && <p className="text-[11px] text-[#64748B]">예정 업무를 찾는 중...</p>}

          {!loading && <div>
            <p className="mb-1 text-[11px] font-semibold text-[#1F2937]">이미 등록된 예정 업무 <span className="font-normal text-[#64748B]">(고르면 그 업무 내용에 바로 들어갑니다)</span></p>
            {upcomingError
              ? <p className="rounded-lg bg-rose-50 px-2.5 py-2 text-[11px] text-rose-700">예정 업무를 불러오지 못했습니다. 아래에서 업무명을 골라 두면 나중에 연결할 수 있습니다.</p>
              : sameShip.length === 0 && !showAllShips && <p className="rounded-lg bg-amber-50 px-2.5 py-2 text-[11px] leading-relaxed text-amber-900">{source?.category ? `${source.category} ` : '같은 구분의 '}예정 업무가 아직 없습니다. 아래에서 업무명을 골라 두면 그 업무를 등록하거나 수정할 때 알려줍니다.</p>}
            <div className="mt-1 flex flex-col gap-1.5">
              {visibleTasks.map(task => (
                <button key={task.id} type="button" aria-pressed={taskIds.includes(task.id)} onClick={() => toggle(taskIds, setTaskIds, task.id)}
                  className={`min-h-10 rounded-lg border px-3 py-2 text-left text-xs font-semibold transition-colors ${taskIds.includes(task.id) ? 'border-[#243B5A] bg-[#243B5A] text-white' : 'border-[#D7DEE8] bg-white text-[#1F2937] hover:bg-[#F5F6F8]'}`}>
                  {taskIds.includes(task.id) ? '✓ ' : ''}{taskLabel(task, showAllShips || norm(task.category) !== norm(source?.category))}
                </button>
              ))}
            </div>
            {shipCount > 0 && <button type="button" onClick={() => setShowAllShips(!showAllShips)} className="mt-1 min-h-9 text-[11px] font-semibold text-[#243B5A] underline">{showAllShips ? '같은 호선만 보기' : `다른 호선·구분 업무도 보기 (${shipCount}건)`}</button>}
          </div>}

          {!loading && !showChips && <button type="button" onClick={() => setShowChips(true)} className="min-h-9 text-[11px] font-semibold text-[#243B5A] underline">찾는 업무가 없나요? (아직 등록되지 않은 업무로 전달)</button>}

          {showChips && <>
          <div>
            <p className="mb-1 text-[11px] font-semibold text-[#1F2937]">아직 등록되지 않은 업무 <span className="font-normal text-[#64748B]">(업무명을 골라 두면 등록·수정할 때 알려줍니다)</span></p>
            <div className="flex flex-wrap gap-1.5">
              {titleOptions.map(option => (
                <button key={`t-${option}`} type="button" onClick={() => toggle(titles, setTitles, option)} className={chipClass(titles.includes(option))}>
                  {option}
                </button>
              ))}
            </div>
          </div>

          <div>
            <p className="mb-1 text-[11px] font-semibold text-[#1F2937]">화물창 <span className="font-normal text-[#64748B]">(선택 · 고르지 않으면 모든 화물창)</span></p>
            <div className="flex flex-wrap gap-1.5">
              {holdOptions.map(option => (
                <button key={`h-${option}`} type="button" onClick={() => toggle(holds, setHolds, option)} className={chipClass(holds.includes(option))}>
                  {option}
                </button>
              ))}
            </div>
          </div>
          </>}

          <p className="rounded-lg bg-white px-2.5 py-2 text-[11px] text-[#475569] border border-[#E2E5E9]">
            {pickedTasks.length > 0 && <span className="block">바로 전달: <span className="font-bold text-[#243B5A]">{pickedTasks.map(t => taskLabel(t, true)).join(', ')}</span></span>}
            {targets.length > 0 && <span className="block">등록되면 안내: <span className="font-bold text-[#243B5A]">{targets.map(t => [t.hold, t.title].filter(Boolean).join(' ')).join(', ')}</span></span>}
            {pickedTasks.length === 0 && targets.length === 0 && '업무를 고르지 않으면 전달되지 않고 비고에만 남습니다.'}
          </p>
          {showChips && <p className="text-[10px] text-[#94A3B8]">칩 추가·수정·삭제는 관리자만 업무 등록 화면에서 할 수 있습니다.</p>}
        </div>
      )}
    </div>
  );
}

// ── 업무 등록 중 전달 내용을 발견했을 때 묻는 창 ──
export function TransferIncludeDialog({
  items,
  onInclude,
  onSkip,
}: {
  items: RemarkTransfer[];
  onInclude: (deleteAfter: boolean) => void;
  onSkip: () => void;
}) {
  const [deleteAfter, setDeleteAfter] = useState(true);
  return (
    <div className="fixed inset-0 z-[115] flex items-center justify-center bg-slate-900/40 p-4">
      <div role="dialog" aria-modal="true" aria-label="전달된 비고" className="w-full max-w-md max-h-[88dvh] space-y-3 overflow-y-auto rounded-2xl border border-[#E2E5E9] bg-white p-4 shadow-2xl">
        <div className="border-b border-[#E2E5E9] pb-2">
          <h3 className="text-sm font-bold text-[#243B5A]">📌 전달된 비고가 있습니다 ({items.length}건)</h3>
          <p className="mt-1 text-[11px] text-[#64748B]">업무 내용에 포함하시겠습니까?</p>
        </div>

        <div className="space-y-2">
          {items.map(item => (
            <div key={item.id} className="rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] p-2.5">
              <p className="mb-1 text-[10px] font-bold text-[#64748B]">
                {shortDate(item.created_at)} · {item.author_name || '작성자 미상'}
                {(item.source_cargo_hold || item.source_title) ? ` · ${[item.source_cargo_hold, item.source_title].filter(Boolean).join(' ')}` : ''}
              </p>
              <p className="whitespace-pre-wrap break-words text-xs text-[#1F2937]">{item.content}</p>
            </div>
          ))}
        </div>

        <label className="flex cursor-pointer items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <input type="checkbox" checked={deleteAfter} onChange={event => setDeleteAfter(event.target.checked)} className="mt-0.5 h-4 w-4 accent-[#243B5A]" />
          <span>포함한 전달 내용은 업무를 저장한 뒤 삭제합니다.<br /><span className="text-[10px] text-amber-800">체크를 풀면 다음 업무에서도 계속 표시됩니다.</span></span>
        </label>

        <div className="flex gap-2 pt-1">
          <button type="button" onClick={onSkip} className="h-10 flex-1 rounded-lg border border-[#E2E5E9] text-xs font-semibold text-[#475569] hover:bg-[#F5F6F8]">포함 안 함</button>
          <button type="button" onClick={() => onInclude(deleteAfter)} className="h-10 flex-[2] rounded-lg bg-[#243B5A] text-xs font-bold text-white hover:bg-[#1B2F49]">업무 내용에 포함</button>
        </div>
      </div>
    </div>
  );
}

// ── 전달 대기 비고: 받을 업무를 찾지 못한 비고를 관리자가 직접 연결하거나 지웁니다 ──
export function TransferPendingModal({ onClose, onForwarded }: { onClose: () => void; onForwarded: (rows: any[]) => void }) {
  const [items, setItems] = useState<RemarkTransfer[] | null>(null);
  const [upcoming, setUpcoming] = useState<UpcomingTask[]>([]);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const appDialog = useAppDialog();

  useEffect(() => {
    let alive = true;
    void Promise.all([fetchPendingTransfers(), fetchUpcomingTasks().catch(() => [] as UpcomingTask[])]).then(([list, tasks]) => {
      if (!alive) return;
      setItems(list);
      setUpcoming(tasks);
    });
    return () => { alive = false; };
  }, []);

  // 같은 비고를 여러 업무명으로 전달해 둔 것은 하나로 묶어 보여줍니다.
  const groups = useMemo(() => {
    const map = new Map<string, RemarkTransfer[]>();
    [...(items || [])].reverse().forEach(item => {
      const key = `${item.source_task_id || item.id}|${item.content}`;
      map.set(key, [...(map.get(key) || []), item]);
    });
    return [...map.entries()];
  }, [items]);

  const removeIds = (ids: string[]) => setItems(prev => (prev || []).filter(item => !ids.includes(item.id)));

  const forward = async (key: string, ids: string[]) => {
    setBusy(true);
    setMessage('');
    const { data, error } = await forwardRemark({ transferIds: ids, taskIds: [picked[key]] });
    if (error) setMessage(error.message);
    else {
      removeIds(ids);
      onForwarded(data);
      setMessage('비고를 업무 내용에 넣었습니다.');
    }
    setBusy(false);
  };

  const discard = (ids: string[]) => appDialog.confirm('전달 비고 삭제', '이 비고를 대기 목록에서 지울까요?\n원래 업무의 비고는 그대로 남습니다.', () => {
    setBusy(true);
    void supabase.from('remark_transfers').delete().in('id', ids).then(({ error }) => {
      if (error) setMessage(`삭제 실패: ${error.message}`);
      else removeIds(ids);
      setBusy(false);
    });
  }, { confirmLabel: '삭제' });

  return (
    <div className="fixed inset-0 z-[115] flex items-end justify-center bg-slate-900/40 sm:items-center sm:p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="전달 대기 비고" className="w-full max-w-lg max-h-[88dvh] space-y-3 overflow-y-auto rounded-t-2xl border border-[#E2E5E9] bg-white p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-xl sm:rounded-2xl" onClick={event => event.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-[#E2E5E9] pb-2">
          <div>
            <h3 className="text-sm font-bold text-[#243B5A]">전달 대기 비고</h3>
            <p className="text-[10px] text-[#64748B]">받을 업무를 아직 찾지 못한 비고입니다. {TRANSFER_EXPIRE_DAYS}일이 지나면 자동으로 정리됩니다.</p>
          </div>
          <button type="button" onClick={onClose} className="h-10 w-10 rounded-lg text-lg text-[#64748B] hover:bg-[#F5F6F8]" aria-label="닫기">×</button>
        </div>
        {appDialog.dialog}
        {message && <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">{message}</p>}
        {!items && <p className="py-6 text-center text-xs text-[#94A3B8]">불러오는 중...</p>}
        {items && groups.length === 0 && <p className="rounded-xl border border-dashed border-[#E2E5E9] px-3 py-8 text-center text-xs text-[#94A3B8]">대기 중인 비고가 없습니다.</p>}
        {groups.map(([key, list]) => {
          const item = list[0];
          const ids = list.map(row => row.id);
          const order = [...upcoming].sort((a, b) => Number(norm(b.category) === norm(item.category)) - Number(norm(a.category) === norm(item.category)));
          return (
            <div key={key} className="space-y-2 rounded-xl border border-[#E2E5E9] p-3">
              <p className="text-[11px] font-bold text-[#64748B]">{shortDate(item.created_at)} · {item.author_name || '작성자 미상'} · {[item.category, item.source_cargo_hold, item.source_title].filter(Boolean).join(' ')}</p>
              <p className="whitespace-pre-wrap break-words rounded-lg bg-[#F5F6F8] p-2.5 text-xs text-[#1F2937]">{item.content}</p>
              <p className="text-[11px] text-[#64748B]">기다리는 업무: {list.map(row => [row.target_cargo_hold, row.target_title].filter(Boolean).join(' ')).join(', ')}</p>
              <AppSelect ariaLabel="비고를 넣을 업무" placeholder={upcoming.length ? '넣을 예정 업무 선택' : '예정 업무가 없습니다'} disabled={busy || !upcoming.length} value={picked[key] || ''} onChange={value => setPicked(prev => ({ ...prev, [key]: value }))}
                className="min-h-10 w-full rounded-lg border border-[#E2E5E9] bg-white px-3 text-xs" options={order.map(task => ({ value: task.id, label: taskLabel(task, true) }))} />
              <div className="flex gap-2">
                <button type="button" disabled={busy || !picked[key]} onClick={() => void forward(key, ids)} className="h-10 flex-[2] rounded-lg bg-[#243B5A] text-xs font-bold text-white hover:bg-[#1B2F49] disabled:opacity-40">업무 내용에 넣기</button>
                <button type="button" disabled={busy} onClick={() => discard(ids)} className="h-10 flex-1 rounded-lg border border-red-200 text-xs font-semibold text-red-600 hover:bg-red-50 disabled:opacity-40">삭제</button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── 삭제한 업무 휴지통 ──
type TrashRow = {
  id: string;
  original_id: string;
  task_title: string | null;
  task_date: string | null;
  category: string | null;
  cargo_hold: string | null;
  deleted_by_name: string | null;
  deleted_at: string;
  payload: Record<string, any>;
};

export function TaskTrashModal({
  open,
  onClose,
  onRestored,
}: {
  open: boolean;
  onClose: () => void;
  onRestored: (row: any) => void;
}) {
  const [rows, setRows] = useState<TrashRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const appDialog = useAppDialog();

  const load = useCallback(async () => {
    setLoading(true);
    setMessage('');
    // 보관 기간이 지난 항목 정리와 목록 조회를 서버가 한 번에 처리합니다.
    const { data, error } = await listTaskTrash();
    if (error) setMessage(`휴지통을 불러오지 못했습니다: ${error.message}`);
    else setRows((data || []) as TrashRow[]);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  if (!open) return null;

  const restore = async (row: TrashRow) => {
    setBusyId(row.id);
    setMessage('');
    const { data, error } = await restoreTaskFromTrash(row.id);
    if (error) {
      setMessage(`복원 실패: ${error.message}`);
      setBusyId(null);
      return;
    }
    setRows(prev => prev.filter(item => item.id !== row.id));
    onRestored(data);
    setMessage(`'${row.task_title || '업무'}' 업무를 복원했습니다.`);
    setBusyId(null);
  };

  const purge = (row: TrashRow) => {
    appDialog.confirm('완전 삭제', `'${row.task_title || '업무'}'을(를) 완전히 삭제할까요?\n복원할 수 없습니다.`, () => { void purgeNow(row); }, { confirmLabel: '완전 삭제' });
  };

  const purgeNow = async (row: TrashRow) => {
    setBusyId(row.id);
    const { error } = await purgeTaskFromTrash(row.id);
    if (error) setMessage(`삭제 실패: ${error.message}`);
    else setRows(prev => prev.filter(item => item.id !== row.id));
    setBusyId(null);
  };

  return (
    <div className="fixed inset-0 z-[115] flex items-end justify-center bg-slate-900/40 sm:items-center sm:p-4" onClick={onClose}>
      <div className="w-full max-w-lg max-h-[88dvh] space-y-3 overflow-y-auto rounded-t-2xl border border-[#E2E5E9] bg-white p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-xl sm:rounded-2xl" onClick={event => event.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-[#E2E5E9] pb-2">
          <div>
            <h3 className="text-sm font-bold text-[#243B5A]">휴지통</h3>
            <p className="text-[10px] text-[#64748B]">삭제한 업무는 {TRASH_KEEP_DAYS}일 동안 보관되며, 이후 자동으로 정리됩니다.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg px-2 py-1 text-lg text-[#64748B] hover:bg-[#F5F6F8]" aria-label="닫기">×</button>
        </div>

        {appDialog.dialog}
        {message && <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">{message}</p>}
        {loading && <p className="py-6 text-center text-xs text-[#94A3B8]">불러오는 중...</p>}
        {!loading && rows.length === 0 && <p className="rounded-xl border border-dashed border-[#E2E5E9] px-3 py-8 text-center text-xs text-[#94A3B8]">휴지통이 비어 있습니다.</p>}

        <div className="space-y-2">
          {rows.map(row => {
            const remarks = String(row.payload?.remarks || '').trim();
            return (
              <div key={row.id} className="rounded-xl border border-[#E2E5E9] p-3">
                <p className="break-words text-sm font-bold text-[#1F2937]">{row.task_title || '(제목 없음)'}</p>
                <p className="mt-0.5 text-[11px] text-[#64748B]">
                  {[row.task_date, row.category, row.cargo_hold].filter(Boolean).join(' · ')}
                </p>
                <p className="mt-0.5 text-[10px] text-[#94A3B8]">
                  {shortDate(row.deleted_at)} 삭제{row.deleted_by_name ? ` · ${row.deleted_by_name}` : ''}
                </p>
                {remarks && <p className="mt-1.5 line-clamp-2 whitespace-pre-wrap rounded-lg bg-[#F5F6F8] px-2.5 py-1.5 text-[11px] text-[#475569]">비고: {remarks}</p>}
                <div className="mt-2 flex gap-2">
                  <button type="button" disabled={busyId === row.id} onClick={() => void restore(row)} className="h-9 flex-[2] rounded-lg bg-[#243B5A] text-xs font-bold text-white hover:bg-[#1B2F49] disabled:opacity-50">복원</button>
                  <button type="button" disabled={busyId === row.id} onClick={() => void purge(row)} className="h-9 flex-1 rounded-lg border border-red-200 text-xs font-semibold text-red-600 hover:bg-red-50 disabled:opacity-50">완전 삭제</button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
