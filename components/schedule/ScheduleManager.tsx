'use client';

// 메인 메뉴 > 근무표 (관리자): 보기와 내려받기는 관리자 전체, 업로드·수정·대휴 승인·휴가 내역은 권한자만
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Download, RefreshCw, Search, ShieldCheck, Upload, X } from 'lucide-react';
import { AppSelect } from '@/components/AppSelect';
import { useAppDialog } from '@/components/AppDialog';
import ShipCrew from '@/components/schedule/ShipCrew';
import MonthGrid, { NoteList, type DayCell } from '@/components/schedule/MonthGrid';
import { TopLayer, TopNotice } from '@/components/TopLayer';
import { supabase } from '@/lib/supabase';
import {
  cabinOf, callScheduleApi, clearMyScheduleCache, codeStyle, dateKey, daysInMonth, displayCode, isRestDay, leaveMark, matchPeople, monthLabel, normalizeCode, parseScheduleFile, THREE_SHIFTS, TWO_SHIFTS, resolveDay, spacedCode, todayKey,
  WEEKDAYS, weekdayOf, type AppPerson, type ManageMonth, type ManageRow, type MatchRow, type ParsedSheet,
} from '@/lib/workSchedule';

const NONE = '__none__';
const EXCLUDE = '__exclude__';
const EDIT_CODES = ['주간', '휴무', '턴', '연차', '오전반차', '오후반차', '대휴', '병가', '예비군', '교육', '출장'];
const panel = 'rounded-xl border border-[#E2E5E9] bg-white p-3 shadow-xs';
const subButton = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-[#E2E5E9] bg-white px-3 text-xs font-bold text-[#243B5A] hover:bg-[#F5F6F8] disabled:opacity-40';
const mainButton = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-[#243B5A] px-4 text-xs font-bold text-white hover:bg-[#1d3049] disabled:opacity-40';
const selectClass = 'min-h-11 w-full rounded-lg border border-[#E2E5E9] bg-white px-3 text-xs font-semibold text-[#1F2937]';
const noteInput = 'min-h-11 min-w-0 flex-1 rounded-lg border border-[#E2E5E9] bg-white px-3 text-base text-[#1F2937] outline-none focus:border-[#243B5A] disabled:opacity-50 sm:text-xs';
const SEEN_KEY = 'work_schedule_history_seen';
const messageOf = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

function Modal({ title, onClose, children, footer }: { title: string; onClose: () => void; children: React.ReactNode; footer: React.ReactNode }) {
  return (
    <TopLayer>
      <div className="fixed inset-0 z-[90000] flex items-end justify-center bg-slate-900/40 sm:items-center sm:p-4">
        <div role="dialog" aria-modal="true" aria-label={title} className="flex max-h-[94dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
          <div className="flex items-center justify-between border-b border-[#E2E5E9] px-4 py-2">
            <h2 className="text-sm font-bold text-[#243B5A]">{title}</h2>
            <button type="button" onClick={onClose} aria-label="닫기" className="flex h-11 w-11 items-center justify-center rounded-lg text-[#64748B] hover:bg-[#F5F6F8]"><X className="h-5 w-5" /></button>
          </div>
          <div className="space-y-3 overflow-y-auto p-3">{children}</div>
          <div className="flex justify-end gap-2 border-t border-[#E2E5E9] p-3 pb-[calc(12px+env(safe-area-inset-bottom))]">{footer}</div>
        </div>
      </div>
    </TopLayer>
  );
}

function UploadDialog({ fileName, sheets, people, retiredNames, data, onClose, onSaved }: {
  fileName: string; sheets: ParsedSheet[]; people: AppPerson[]; retiredNames: Set<string>; data: ManageMonth; onClose: () => void; onSaved: (months: string[]) => void;
}) {
  const thisMonth = todayKey().slice(0, 7);
  const exists = (month: string) => data.months.includes(month);
  // 엑셀의 모든 달을 올립니다. 이미 올라온 지난달만 기본으로 빼 둡니다. (다시 올릴 필요가 없음)
  const [months, setMonths] = useState<Set<string>>(() => new Set(sheets.filter((sheet) => !exists(sheet.month) || sheet.month >= thisMonth).map((sheet) => sheet.month)));
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [announce, setAnnounce] = useState(true);

  // 같은 사람은 달마다 고르지 않도록 이름(같은 이름이면 순서)으로 한 번만 고릅니다.
  const plans = sheets.filter((sheet) => months.has(sheet.month)).map((sheet) => {
    const matches = matchPeople(sheet.rows, people, data.aliases);
    const seen: Record<string, number> = {};
    const rows = sheet.rows.map((row, i) => {
      const nth = (seen[row.name] = (seen[row.name] || 0) + 1);
      const match = matches[i];
      const retired = !match.userId && !match.mustChoose && retiredNames.has(row.name);
      const key = `${row.name}#${nth}`;
      // 퇴사자는 이번 달부터의 근무표에서 기본으로 제외하고, 지난달에는 기록으로 남깁니다.
      const choice = match.userId ? match.userId : picked[key] || (match.mustChoose ? '' : retired && sheet.month >= thisMonth ? EXCLUDE : NONE);
      return { row, key, match, retired, choice };
    });
    return { sheet, rows };
  });
  const todo = new Map<string, { key: string; row: ParsedSheet['rows'][number]; match: MatchRow; retired: boolean; choice: string; months: string[] }>();
  // 이번 달부터 근무표에 있는 사람과, 이름이 같아 꼭 골라야 하는 사람만 확인을 받습니다.
  plans.forEach(({ sheet, rows }) => rows.forEach((item) => {
    if (item.match.userId || (sheet.month < thisMonth && !item.match.mustChoose)) return;
    todo.set(item.key, { ...item, months: [...(todo.get(item.key)?.months || []), sheet.month] });
  }));
  const waiting = [...todo.values()].filter((item) => !item.choice).length;
  const unknown = plans.filter(({ sheet }) => sheet.month >= thisMonth).flatMap(({ sheet }) => sheet.unknown.map((u) => ({ ...u, month: sheet.month })));
  const overwrites = plans.filter(({ sheet }) => exists(sheet.month)).map(({ sheet }) => monthLabel(sheet.month));
  const noChart = plans.filter(({ sheet }) => !sheet.chart.length).map(({ sheet }) => monthLabel(sheet.month));

  const save = async () => {
    const items = plans.map(({ sheet, rows }) => ({
      month: sheet.month, source: `${fileName} / ${sheet.sheet}`, chart: sheet.chart, changed: exists(sheet.month),
      rows: rows.filter((item) => item.choice !== EXCLUDE).map((item) => ({ ...item.row, userId: item.choice === NONE ? null : item.choice })),
    }));
    const twice = items.find(({ rows }) => { const ids = rows.map((row) => row.userId).filter(Boolean); return new Set(ids).size !== ids.length; });
    if (twice) { setError(`${monthLabel(twice.month)}: 한 계정이 두 사람에게 연결되어 있습니다. 다시 확인해 주세요.`); return; }
    setBusy(true);
    setError('');
    try {
      await callScheduleApi('upload-many', { items, announce });
      onSaved(items.map((item) => item.month));
    } catch (e) {
      setError(messageOf(e, '업로드에 실패했습니다.'));
      setBusy(false);
    }
  };
  const toggleMonth = (month: string) => setMonths((prev) => { const next = new Set(prev); if (next.has(month)) next.delete(month); else next.add(month); return next; });

  return (
    <Modal title="근무표 업로드 확인" onClose={busy ? () => {} : onClose} footer={<>
      <button type="button" className={subButton} disabled={busy} onClick={onClose}>취소</button>
      <button type="button" className={mainButton} disabled={busy || waiting > 0 || !plans.length} onClick={save}>{busy ? '저장 중...' : waiting ? `${waiting}명 선택 필요` : `${plans.length}개월 저장`}</button>
    </>}>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs font-bold text-[#1F2937]"><span>올릴 달 ({plans.length}/{sheets.length})</span>
          <button type="button" disabled={busy} onClick={() => setMonths(new Set(plans.length === sheets.length ? [] : sheets.map((sheet) => sheet.month)))} className="min-h-9 px-2 text-[#243B5A] underline">{plans.length === sheets.length ? '모두 해제' : '모두 선택'}</button></div>
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
          {sheets.map((sheet) => <label key={sheet.month} className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-2.5 text-xs ${months.has(sheet.month) ? 'border-[#243B5A] bg-[#EEF2F7]' : 'border-[#E2E5E9]'}`}>
            <input type="checkbox" checked={months.has(sheet.month)} disabled={busy} onChange={() => { toggleMonth(sheet.month); setError(''); }} className="h-4 w-4 accent-[#243B5A]" />
            <span><b className="block">{monthLabel(sheet.month)}</b><span className="text-2xs text-[#64748B]">{sheet.rows.length}명{exists(sheet.month) ? ' · 이미 있음' : ''}</span></span>
          </label>)}
        </div>
      </div>
      {overwrites.length > 0 && <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900"><b>{overwrites.join(', ')}</b>은 이미 올라온 달입니다. 저장하면 앱에서 고친 근무와 CABIN 업무 내용까지 이 파일 내용으로 바뀝니다. 그대로 두려면 체크를 빼 주세요. 비고와 직원이 정한 연차·반차·대휴는 그대로 남습니다.</div>}
      {noChart.length > 0 && <div className="rounded-lg bg-[#F5F6F8] p-3 text-xs leading-relaxed text-[#1F2937]">{noChart.join(', ')}은 공정 스케줄이 없습니다. 이미 올라온 공정 스케줄은 그대로 두고, 새로 올리는 달은 CABIN 업무명이 비어 있게 됩니다.</div>}
      <label className="flex min-h-11 items-center gap-2 rounded-lg border border-[#E2E5E9] px-3 py-2 text-xs text-[#1F2937]">
        <input type="checkbox" checked={announce} disabled={busy} onChange={(e) => setAnnounce(e.target.checked)} className="h-4 w-4 accent-[#243B5A]" />
        <span><b>전 직원에게 알림 보내기</b><span className="block text-2xs text-[#64748B]">여러 달을 올려도 한 번만 가고, 이번 달부터의 근무표만 알립니다.</span></span>
      </label>
      {todo.size > 0 && <div className="space-y-2">
        <div className="text-xs font-bold text-[#1F2937]">계정 확인이 필요한 사람</div>
        {[...todo.values()].map(({ key, row, match, retired, choice, months: inMonths }) => {
          const start = Object.keys(row.days).map(Number).sort((a, b) => a - b)[0];
          return (
            <div key={key} className="space-y-1.5 rounded-lg border border-[#E2E5E9] p-2.5">
              <div className="text-xs"><b>{row.name}</b> <span className="text-[#64748B]">{row.team}{retired ? ' · 퇴사자' : ''} · {inMonths.map((month) => `${Number(month.slice(5))}월`).join(', ')}{start ? ` · ${start}일 ${displayCode(row.days[start])}부터` : ''}</span></div>
              <AppSelect ariaLabel={`${row.name} 계정 선택`} placeholder="이름이 같은 사람이 있습니다. 선택해 주세요" className={selectClass} value={choice}
                onChange={(v) => setPicked((prev) => ({ ...prev, [key]: v }))}
                options={[{ value: NONE, label: '미등록 (나중에 연결)' }, { value: EXCLUDE, label: '근무표에서 제외' }, ...[...match.candidates, ...people.filter((p) => !match.candidates.some((c) => c.id === p.id))].map((p) => ({ value: p.id, label: `${p.name} (${p.id})` }))]} />
            </div>
          );
        })}
      </div>}
      {unknown.length > 0 && <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900">
        <b>처음 보는 근무 표기 {unknown.length}건</b> (적힌 그대로 저장하고, 근무일로 봅니다)<br />{unknown.slice(0, 8).map((u) => `${u.name} ${Number(u.month.slice(5))}/${u.day} "${u.code}"`).join(', ')}{unknown.length > 8 ? ' 등' : ''}
      </div>}
      {error && <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700">{error}</div>}
    </Modal>
  );
}

/** 표에서 날짜를 눌러 열면 그날이 바로 선택되고, 달력은 접어 둡니다. 이름을 누르면 달력에서 여러 날을 고릅니다. */
function EditDialog({ row, initialDay, data, people, onClose, onSaved }: { row: ManageRow; initialDay: number | null; data: ManageMonth; people: AppPerson[]; onClose: () => void; onSaved: (message: string) => void }) {
  const [changes, setChanges] = useState<Record<string, string | null>>({});
  const [notes, setNotes] = useState<Record<string, string | null>>({});
  // 입력 중인 비고(null = 손대지 않음)와 직접 입력하는 근무
  const [noteText, setNoteText] = useState<string | null>(null);
  const [custom, setCustom] = useState('');
  const [selected, setSelected] = useState<Set<number>>(new Set(initialDay ? [initialDay] : []));
  const [single, setSingle] = useState(initialDay);
  const ships = Array.from(new Set([...data.chart.flatMap((c) => c.ships), ...data.rows.flatMap((r) => Object.values(r.days).map((code) => cabinOf(code)?.ship || ''))])).filter(Boolean).sort();
  const [ship, setShip] = useState(ships[0] || '');
  const [account, setAccount] = useState(row.userId || NONE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const cells: Record<number, DayCell> = {};
  for (let day = 1; day <= daysInMonth(data.month); day++) {
    const leave = data.leaves.find((item) => item.userId === row.userId && item.date === dateKey(data.month, day));
    const note = (day in notes ? notes[day] : row.notes?.[day]) || undefined;
    cells[day] = day in changes ? { code: changes[day] || '', mark: '수정', note }
      : { note, code: resolveDay(row.days[day], leave).code, mark: leave?.status === 'approved' ? '본인 설정' : leaveMark(leave) };
  }
  const toggle = (day: number) => setSelected((prev) => { const next = new Set(prev); if (next.has(day)) next.delete(day); else next.add(day); return next; });
  // 고른 날의 비고가 모두 같으면 그 내용을 보여주고 고칠 수 있게 합니다.
  const shown = new Set(Array.from(selected).map((day) => cells[day].note || ''));
  const noteValue = noteText ?? (shown.size === 1 ? [...shown][0] : '');
  const forSelected = (value: string | null) => Object.fromEntries(Array.from(selected).map((day) => [String(day), value]));
  const nextNotes = () => noteText === null || !selected.size ? notes : { ...notes, ...forSelected(noteText.trim() || null) };
  /** code가 undefined면 비고만 넣습니다. */
  const apply = (code?: string | null) => {
    if (code !== undefined) setChanges((prev) => ({ ...prev, ...forSelected(code) }));
    setNotes(nextNotes());
    setNoteText(null);
    setCustom('');
    if (!single) setSelected(new Set());
  };
  const openCalendar = () => {
    // 이미 바꾼 날은 선택을 풀어, 다음에 고르는 날과 섞이지 않게 합니다.
    setNotes(nextNotes());
    setNoteText(null);
    if (single && (single in changes || single in nextNotes())) setSelected(new Set());
    setSingle(null);
  };
  const accountChanged = account !== (row.userId || NONE);
  const allNotes = nextNotes();
  const count = new Set([...Object.keys(changes), ...Object.keys(allNotes)]).size;

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      if (accountChanged) await callScheduleApi('link', { rowId: row.id, userId: account === NONE ? null : account });
      if (count) await callScheduleApi('set-days', { rowId: row.id, days: changes, notes: allNotes });
      onSaved(`${row.name}님의 근무표를 저장했습니다.`);
    } catch (e) {
      setError(messageOf(e, '저장에 실패했습니다.'));
      setBusy(false);
    }
  };

  const chip = 'min-h-11 rounded-lg border border-[#E2E5E9] text-xs font-bold disabled:opacity-40';
  return (
    <Modal title={`${row.name} · ${monthLabel(data.month)}`} onClose={busy ? () => {} : onClose} footer={<>
      <button type="button" className={subButton} disabled={busy} onClick={onClose}>닫기</button>
      <button type="button" className={mainButton} disabled={busy || (!count && !accountChanged)} onClick={save}>{busy ? '저장 중...' : count ? `${count}일 변경 저장` : '저장'}</button>
    </>}>
      {single ? <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2"><b className="text-base text-[#243B5A]">{Number(data.month.slice(5))}월 {single}일 ({WEEKDAYS[weekdayOf(dateKey(data.month, single))]})</b>
          <span className={`rounded-full px-3 py-1 text-xs font-bold ${codeStyle(cells[single].code, isRestDay(dateKey(data.month, single), data.holidays))}`}>{displayCode(cells[single].code) || '근무 없음'}</span>{cells[single].mark && <span className="text-2xs font-bold text-violet-700">{cells[single].mark}</span>}</div>
        <button type="button" onClick={openCalendar} className={`${subButton} shrink-0`}><CalendarDays className="h-4 w-4" /> 다른 날도 선택</button>
      </div> : <>
        <MonthGrid month={data.month} cells={cells} selected={selected} onSelect={toggle} holidays={data.holidays} />
        <NoteList month={data.month} cells={cells} />
      </>}
      <div className="space-y-2 rounded-xl bg-[#F5F6F8] p-3">
        <div className="text-xs font-bold text-[#1F2937]">{single ? '비고를 적거나 바꿀 근무를 누른 뒤 저장하세요.' : selected.size ? `${selected.size}일 선택됨. 비고를 적거나 바꿀 근무를 누르세요.` : '바꿀 날짜를 먼저 누르세요. (여러 날 가능)'}</div>
        <div className="flex gap-1.5">
          <input value={noteValue} disabled={!selected.size || busy} maxLength={200} onChange={(e) => setNoteText(e.target.value)} aria-label="비고" placeholder="비고 (예: 병원 진료, 밀폐공간 특별교육)" className={noteInput} />
          {!single && <button type="button" disabled={!selected.size || noteText === null} onClick={() => apply()} className={`${chip} shrink-0 bg-white px-3 text-[#243B5A]`}>비고 넣기</button>}
        </div>
        <p className="text-2xs text-[#64748B]">비고는 본인과 관리자에게 보입니다.{!single && ' 비고를 적고 아래 근무를 누르면 함께 들어갑니다.'}</p>
        <div className="grid grid-cols-4 gap-1.5">
          {EDIT_CODES.map((code) => <button key={code} type="button" disabled={!selected.size} onClick={() => apply(code)} className={`${chip} ${codeStyle(code)}`}>{code}</button>)}
        </div>
        {ships.length > 0 && <div className="grid grid-cols-[1.4fr_1fr_1fr] gap-1.5">
          <AppSelect ariaLabel="CABIN 호선" className={selectClass} value={ship} onChange={setShip} options={ships.map((s) => ({ value: s, label: `S${s}` }))} />
          {TWO_SHIFTS.map((shift) => <button key={shift} type="button" disabled={!selected.size} onClick={() => apply(`S${ship} ${shift}`)} className={`${chip} ${codeStyle(`S${ship} ${shift}`)}`}>CABIN {shift}</button>)}
        </div>}
        {ships.length > 0 && <div className="grid grid-cols-3 gap-1.5">
          {THREE_SHIFTS.map((shift, i) => <button key={shift} type="button" disabled={!selected.size} onClick={() => apply(`S${ship} ${shift}`)} className={`${chip} ${codeStyle(`S${ship} ${shift}`)}`}>{shift} ({['A·1', 'B·2', 'C·3'][i]})</button>)}
        </div>}
        <div className="flex gap-1.5">
          <input value={custom} disabled={!selected.size || busy} maxLength={20} onChange={(e) => setCustom(e.target.value)} aria-label="근무 직접 입력" placeholder="다른 근무 직접 입력 (예: 건강검진)" className={noteInput} />
          <button type="button" disabled={!selected.size || !custom.trim()} onClick={() => apply(normalizeCode(custom))} className={`${chip} shrink-0 bg-white px-3 text-[#243B5A]`}>넣기</button>
        </div>
        <button type="button" disabled={!selected.size} onClick={() => apply(null)} className={`${chip} w-full bg-white text-rose-700`}>근무 비우기</button>
      </div>
      <div className="space-y-1">
        <div className="text-2xs font-bold text-[#64748B]">연결된 계정</div>
        <AppSelect ariaLabel="연결 계정" className={selectClass} value={account} onChange={setAccount} options={[{ value: NONE, label: '미등록 (연결 안 함)' }, ...people.map((p) => ({ value: p.id, label: `${p.name} (${p.id})` }))]} />
      </div>
      {error && <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700">{error}</div>}
    </Modal>
  );
}

function ManagersDialog({ data, people, onClose, onSaved }: { data: ManageMonth; people: AppPerson[]; onClose: () => void; onSaved: () => void }) {
  const owners = data.managers.filter((m) => m.owner);
  const before = data.managers.filter((m) => !m.owner).map((m) => m.id);
  const [picked, setPicked] = useState<Set<string>>(new Set(before));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const candidates = people.filter((p) => p.admin && !owners.some((m) => m.id === p.id));
  const changed = picked.size !== before.length || before.some((id) => !picked.has(id));
  const toggle = (id: string) => setPicked((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await callScheduleApi('set-managers', { userIds: candidates.filter((p) => picked.has(p.id)).map((p) => p.id) });
      onSaved();
    } catch (e) {
      setError(messageOf(e, '저장에 실패했습니다.'));
      setBusy(false);
    }
  };
  return (
    <Modal title="근무표 권한 관리" onClose={busy ? () => {} : onClose} footer={<>
      <button type="button" className={subButton} disabled={busy} onClick={onClose}>닫기</button>
      <button type="button" className={mainButton} disabled={busy || !changed} onClick={save}>{busy ? '저장 중...' : '저장'}</button>
    </>}>
      <p className="rounded-lg bg-[#F5F6F8] p-3 text-xs leading-relaxed text-[#1F2937]">선택한 사람은 근무표 업로드·수정·대휴 승인을 할 수 있고, 직원이 연차·반차를 등록하거나 취소하면 알림을 받습니다. 권한을 주고 빼는 것은 최초 담당자({owners.map((m) => m.name || m.id).join(', ')})만 할 수 있습니다.</p>
      <div className="divide-y divide-[#E2E5E9] rounded-lg border border-[#E2E5E9]">
        {candidates.map((p) => (
          <label key={p.id} className="flex min-h-11 cursor-pointer items-center gap-3 px-3 text-xs">
            <input type="checkbox" className="h-5 w-5 accent-[#243B5A]" checked={picked.has(p.id)} disabled={busy} onChange={() => toggle(p.id)} />
            <b className="text-[#1F2937]">{p.name}</b><span className="text-[#64748B]">{p.id}</span>
          </label>
        ))}
      </div>
      <p className="text-2xs text-[#64748B]">인사관리 메뉴를 쓰는 관리자 계정만 표시됩니다.</p>
      {error && <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700">{error}</div>}
    </Modal>
  );
}

/** 권한이 없는 관리자가 이름을 눌렀을 때: 보기 전용 달력 */
function ViewDialog({ row, day: picked, data, onClose }: { row: ManageRow; day: number | null; data: ManageMonth; onClose: () => void }) {
  const cells: Record<number, DayCell> = {};
  for (let day = 1; day <= daysInMonth(data.month); day++) {
    const leave = data.leaves.find((item) => item.userId === row.userId && item.date === dateKey(data.month, day));
    cells[day] = { code: resolveDay(row.days[day], leave).code, note: row.notes?.[day] };
  }
  return (
    <Modal title={`${row.name} · ${monthLabel(data.month)}`} onClose={onClose} footer={<button type="button" className={subButton} onClick={onClose}>닫기</button>}>
      <MonthGrid month={data.month} cells={cells} selected={new Set(picked ? [picked] : [])} onSelect={() => {}} holidays={data.holidays} />
      <NoteList month={data.month} cells={cells} />
    </Modal>
  );
}

/** 직원이 등록·취소한 휴가 내역. 이 기기에서 처음 보는 것은 '새 내역'으로 표시합니다. */
function LeaveHistory({ items, busy, onDelete }: { items: NonNullable<ManageMonth['history']>; busy: boolean; onDelete: (ids: number[]) => void }) {
  const [seen] = useState(() => { try { return Number(localStorage.getItem(SEEN_KEY)) || 0; } catch { return 0; } });
  const [open, setOpen] = useState(false);
  const latest = items[0]?.id || 0;
  useEffect(() => { try { if (latest) localStorage.setItem(SEEN_KEY, String(latest)); } catch { /* 저장소를 쓸 수 없는 환경 */ } }, [latest]);
  if (!items.length) return null;
  const fresh = items.filter((item) => item.id > seen).length;
  return (
    <div className={`${panel} space-y-1.5`}>
      <div className="flex items-center justify-between text-xs font-bold text-[#1F2937]">
        <span>전체 직원 휴가 등록·취소 내역 <span className="font-semibold text-[#64748B]">(최근 7일)</span>{fresh > 0 && <span className="ml-1.5 inline-block whitespace-nowrap rounded-full bg-rose-600 px-2 py-0.5 text-2xs text-white">새 내역 {fresh}</span>}</span>
        <span className="flex shrink-0">
          {items.length > 3 && <button type="button" onClick={() => setOpen(!open)} className="min-h-9 px-2 text-[#243B5A] underline">{open ? '접기' : `전체 ${items.length}건`}</button>}
          <button type="button" disabled={busy} onClick={() => onDelete(items.map((item) => item.id))} className="min-h-9 px-2 text-rose-700 underline disabled:opacity-40">모두 지우기</button>
        </span>
      </div>
      <ul className="divide-y divide-[#E2E5E9]">
        {(open ? items : items.slice(0, 3)).map((item) => (
          <li key={item.id} className="flex min-h-9 items-center justify-between gap-2 py-1.5 text-xs">
            <span className={item.action === 'cancel' ? 'text-[#64748B]' : ''}>{item.id > seen && <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-rose-600 align-middle" aria-label="새 내역" />}<b>{item.name || '이름 없음'}</b> {item.date} ({WEEKDAYS[weekdayOf(item.date)]}) <b>{item.kind}</b> {item.action === 'cancel' ? '취소' : item.kind === '대휴' ? '신청' : '등록'}</span>
            <span className="flex shrink-0 items-center text-2xs text-[#94A3B8]">{new Date(item.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}
              <button type="button" disabled={busy} onClick={() => onDelete([item.id])} aria-label={`${item.name || '이름 없음'} ${item.date} 내역 지우기`} className="ml-1 flex h-9 w-9 items-center justify-center rounded-lg text-[#64748B] hover:bg-[#F5F6F8] disabled:opacity-40"><X className="h-4 w-4" /></button>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// 근무표를 열 때 구성원 이름만 한 번 조회합니다.
export default function ScheduleManager() {
  const [people, setPeople] = useState<AppPerson[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setError('');
    const { data, error: loadError } = await supabase.from('app_users').select('id, name, department, role, is_suspended').order('name', { ascending: true });
    if (loadError) { setError('구성원 목록을 불러오지 못했습니다.'); return; }
    setPeople((data || []).filter((u) => !u.is_suspended || u.department === '퇴사자').map((u) => ({
      id: String(u.id), name: u.name, retired: u.department === '퇴사자',
      admin: ['ADMIN', 'SUPER_ADMIN'].includes(String(u.role || '').trim().toUpperCase()),
    })));
  }, []);
  useEffect(() => { void load(); }, [load]);

  return (
    <div className="w-full min-h-screen space-y-1.5 px-1 py-1.5 text-[#1F2937] sm:p-2">
      {people ? <ScheduleBoard people={people} />
        : error ? <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-center text-xs text-rose-700">{error} <button type="button" onClick={() => void load()} className="min-h-11 px-2 font-bold underline">다시 시도</button></div>
          : <p className="py-10 text-center text-xs text-[#64748B]">근무표를 불러오는 중...</p>}
    </div>
  );
}

function ScheduleBoard({ people: everyone }: { people: AppPerson[] }) {
  const people = everyone.filter((p) => !p.retired);
  const retiredNames = new Set(everyone.filter((p) => p.retired).map((p) => p.name.replace(/\s+/g, '')));
  const dialog = useAppDialog();
  const [data, setData] = useState<ManageMonth | null>(null);
  const [day, setDay] = useState(1);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [upload, setUpload] = useState<{ fileName: string; sheets: ParsedSheet[] } | null>(null);
  const [editing, setEditing] = useState<{ row: ManageRow; day: number | null } | null>(null);
  const [search, setSearch] = useState('');
  const [managersOpen, setManagersOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async (month?: string, keepDay = false) => {
    setBusy(true);
    setError('');
    try {
      const next = await callScheduleApi<ManageMonth>('manage', month ? { month } : {});
      setData(next);
      const today = todayKey();
      if (!keepDay) setDay(next.month === today.slice(0, 7) ? Number(today.slice(8)) : 1);
    } catch (e) {
      setError(messageOf(e, '근무표를 불러오지 못했습니다.'));
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 3000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const chooseFile = async (file?: File) => {
    if (fileRef.current) fileRef.current.value = '';
    if (!file) return;
    setBusy(true);
    try {
      const sheets = await parseScheduleFile(await file.arrayBuffer());
      if (!sheets.length) dialog.alert('근무표를 찾지 못했습니다', "근무 기간('2027-01-01 ~ 2027-01-31')과 이름이 적힌 시트가 있는지 확인해 주세요.");
      else setUpload({ fileName: file.name, sheets });
    } catch (e) {
      console.error('근무표 파일 읽기 실패:', e);
      dialog.alert('파일 읽기 실패', '엑셀 파일(.xlsx)인지 확인해 주세요.');
    } finally {
      setBusy(false);
    }
  };

  const download = async () => {
    if (!data) return;
    setBusy(true);
    try {
      // 내려받는 순간의 최신 내용으로 만듭니다.
      const latest = await callScheduleApi<ManageMonth>('manage', { month: data.month });
      setData(latest);
      const { downloadScheduleExcel } = await import('@/lib/workScheduleExcel');
      await downloadScheduleExcel(latest);
    } catch (e) {
      dialog.alert('다운로드 실패', messageOf(e, '잠시 후 다시 시도해 주세요.'));
    } finally {
      setBusy(false);
    }
  };

  const decide = async (item: ManageMonth['pending'][number], approve: boolean) => {
    setBusy(true);
    try {
      await callScheduleApi('decide', { userId: item.userId, date: item.date, approve });
      setNotice(`${item.name || item.userId}님의 ${item.kind}를 ${approve ? '승인' : '반려'}했습니다.`);
    } catch (e) {
      dialog.alert('처리 실패', messageOf(e, '잠시 후 다시 시도해 주세요.'));
    }
    await load(data?.month, true);
  };

  // 내역만 지웁니다. 등록된 휴가는 그대로이며, 다시 조회하지 않고 화면에서만 뺍니다.
  const deleteHistory = (ids: number[]) => dialog.confirm('휴가 내역 지우기', `내역 ${ids.length}건을 지울까요?\n등록된 휴가와 근무표는 바뀌지 않습니다.\n다른 권한자 화면에서도 함께 사라집니다.`, () => {
    setBusy(true);
    void callScheduleApi('history-delete', { ids })
      .then(() => setData((prev) => prev && { ...prev, history: (prev.history || []).filter((item) => !ids.includes(item.id)) }))
      .catch((e) => dialog.alert('지우지 못했습니다', messageOf(e, '잠시 후 다시 시도해 주세요.')))
      .finally(() => setBusy(false));
  }, { confirmLabel: '지우기' });

  const total = data ? daysInMonth(data.month) : 0;
  const codeOf = (row: ManageRow, d: number) => {
    const leave = row.userId && data ? data.leaves.find((item) => item.userId === row.userId && item.date === dateKey(data.month, d)) : undefined;
    return resolveDay(row.days[d], leave).code;
  };
  const restDay = (d: number) => !!data && isRestDay(dateKey(data.month, d), data.holidays);
  const keyword = search.replace(/\s+/g, '').toLowerCase();
  // '8203', '8203 주간'처럼 적으면 호선 근무자를 찾습니다.
  const shipSearch = /^s?(\d{4})(?:호선)?(주간|야간|day|evening|night)?$/i.exec(keyword);
  const rows = (data?.rows || []).filter((row) => !keyword || `${row.name}${row.team}`.replace(/\s+/g, '').toLowerCase().includes(keyword));
  const teams = Array.from(new Set(rows.map((row) => row.team)));

  return (
    <div className="space-y-3">
      {dialog.dialog}
      <TopNotice message={notice} tone="auto" />
      <div className={`${panel} space-y-2`}>
        <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
          {data && data.months.length > 0 && <div className="col-span-2 sm:w-48"><AppSelect ariaLabel="근무표 월" className={selectClass} value={data.month} onChange={(month) => load(month)} options={data.months.map((m) => ({ value: m, label: monthLabel(m) }))} /></div>}
          {data?.manager && <button type="button" className={mainButton} disabled={busy} onClick={() => fileRef.current?.click()}><Upload className="h-4 w-4" /> 업로드</button>}
          <button type="button" className={subButton} disabled={busy || !data?.rows.length} onClick={download}><Download className="h-4 w-4" /> 다운로드</button>
          <button type="button" className={subButton} disabled={busy} onClick={() => load(data?.month, true)}><RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} /> 새로고침</button>
          {data?.owner && <button type="button" className={subButton} disabled={busy} onClick={() => setManagersOpen(true)}><ShieldCheck className="h-4 w-4" /> 권한 관리</button>}
          <input ref={fileRef} type="file" accept=".xlsx" className="hidden" aria-label="근무표 파일" onChange={(e) => chooseFile(e.target.files?.[0])} />
        </div>
        {data && data.rows.length > 0 && <label className="relative block sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94A3B8]" />
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="이름·팀·호선 검색 (예: 8203)" aria-label="근무표 인원 검색" className="min-h-11 w-full rounded-lg border border-[#E2E5E9] bg-white pl-9 pr-3 text-base outline-none focus:border-[#243B5A] sm:text-xs" />
        </label>}
        {data?.info && <p className="break-all text-2xs text-[#64748B]">{data.info.source} · {new Date(data.info.uploadedAt).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })} {data.info.uploadedBy || ''} 업로드</p>}
      </div>
      {error && <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700">{error} <button type="button" className="ml-2 underline" onClick={() => load()}>다시 시도</button></div>}
      {!data && busy && <div className={`${panel} py-16 text-center text-xs text-[#64748B]`}>근무표를 불러오는 중...</div>}

      {data?.manager && data.pending.length > 0 && <div className={`${panel} space-y-2`}>
        <div className="text-xs font-bold text-violet-800">대휴 승인 대기 {data.pending.length}건</div>
        {data.pending.map((item) => (
          <div key={`${item.userId}-${item.date}`} className="flex items-center justify-between gap-2 rounded-lg bg-violet-50 p-2 text-xs">
            <span><b>{item.name || item.userId}</b> <span className="font-bold text-violet-800">{item.kind}</span><br />{item.date} ({WEEKDAYS[weekdayOf(item.date)]})</span>
            <span className="flex shrink-0 gap-1.5">
              <button type="button" className={subButton} disabled={busy} onClick={() => decide(item, false)}>반려</button>
              <button type="button" className={mainButton} disabled={busy} onClick={() => decide(item, true)}>승인</button>
            </span>
          </div>
        ))}
      </div>}

      {data?.manager && <LeaveHistory key={data.history?.[0]?.id || 0} items={data.history || []} busy={busy} onDelete={deleteHistory} />}

      {data && !data.rows.length && !busy && <div className={`${panel} py-16 text-center text-xs text-[#64748B]`}>올라온 근무표가 없습니다.{data.manager ? ' 엑셀 파일을 업로드해 주세요.' : ''}</div>}

      {data && shipSearch && <ShipCrew key={shipSearch[1]} ship={shipSearch[1]} shift={shipSearch[2] && [...TWO_SHIFTS, ...THREE_SHIFTS].find((name) => name.toLowerCase() === shipSearch[2].toLowerCase())} version={data} />}
      {data && data.rows.length > 0 && !rows.length && !shipSearch && <div className={`${panel} py-10 text-center text-xs text-[#64748B]`}>{/^s?\d+$/.test(keyword) ? '호선 번호 4자리를 입력해 주세요.' : `'${search}' 검색 결과가 없습니다.`}</div>}
      {data && rows.length > 0 && !shipSearch && <>
        {/* 모바일: 하루씩 보는 목록 */}
        <div className={`${panel} max-h-[calc(100dvh-170px)] space-y-3 overflow-y-auto pt-0 md:hidden`}>
          <div className="sticky top-0 z-10 -mx-3 flex items-center justify-between border-b border-[#E2E5E9] bg-white px-3 py-1">
            <button type="button" aria-label="이전 날" disabled={day <= 1} onClick={() => setDay(day - 1)} className="flex h-11 w-11 items-center justify-center rounded-lg disabled:opacity-25"><ChevronLeft className="h-5 w-5" /></button>
            <span className="text-sm font-extrabold text-[#243B5A]">{Number(data.month.slice(5))}월 {day}일 ({WEEKDAYS[weekdayOf(dateKey(data.month, day))]})</span>
            <button type="button" aria-label="다음 날" disabled={day >= total} onClick={() => setDay(day + 1)} className="flex h-11 w-11 items-center justify-center rounded-lg disabled:opacity-25"><ChevronRight className="h-5 w-5" /></button>
          </div>
          {teams.map((team) => (
            <div key={team}>
              <div className="mb-1 text-2xs font-bold text-[#64748B]">{team}</div>
              <div className="divide-y divide-[#E2E5E9] rounded-lg border border-[#E2E5E9]">
                {rows.filter((row) => row.team === team).map((row) => (
                  <button key={row.id} type="button" onClick={() => setEditing({ row, day })} className="flex min-h-11 w-full items-center justify-between px-3 text-left text-xs">
                    <span className="font-bold text-[#1F2937]">{row.name}{!row.userId && <em className="ml-1.5 text-2xs font-semibold not-italic text-amber-700">미등록</em>}{row.notes?.[day] && <span className="block text-2xs font-normal text-amber-800">{row.notes[day]}</span>}</span>
                    <span className={`shrink-0 rounded-full px-2.5 py-1 text-2xs font-bold ${codeStyle(codeOf(row, day), restDay(day))}`}>{codeOf(row, day) || '-'}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>

        {/* PC: 한 달 전체 표. 표 안에서 스크롤하므로 날짜·요일과 이름이 항상 보입니다. */}
        <div className="hidden max-h-[calc(100dvh-90px)] overflow-auto rounded-xl border border-[#E2E5E9] bg-white shadow-xs md:block">
          <table className="w-full border-separate border-spacing-0 text-center text-2xs">
            <thead><tr className="bg-[#F5F6F8]">
              <th className="sticky left-0 top-0 z-30 min-w-24 border-b border-r border-[#E2E5E9] bg-[#F5F6F8] p-1.5 text-left text-xs">이름</th>
              {Array.from({ length: total }, (_, i) => {
                const week = weekdayOf(dateKey(data.month, i + 1));
                return <th key={i} className={`sticky top-0 z-20 min-w-10 border-b border-r border-[#E2E5E9] bg-[#F5F6F8] p-1 ${week === 0 || data.holidays?.includes(dateKey(data.month, i + 1)) ? 'text-rose-600' : week === 6 ? 'text-blue-600' : ''}`}>{i + 1}<br />{WEEKDAYS[week]}</th>;
              })}
            </tr></thead>
            <tbody>{teams.map((team) => <React.Fragment key={team}>
              <tr><td colSpan={total + 1} className="border-b border-[#E2E5E9] bg-slate-50 p-1.5 text-left text-xs font-bold text-[#64748B]"><span className="sticky left-1.5">{team}</span></td></tr>
              {rows.filter((row) => row.team === team).map((row) => (
                <tr key={row.id} onClick={() => setEditing({ row, day: null })} className="cursor-pointer hover:outline hover:outline-2 hover:outline-[#243B5A]">
                  <th className="sticky left-0 z-10 border-b border-r border-[#E2E5E9] bg-white p-1.5 text-left text-xs"><button type="button" className="font-bold">{row.name}</button>{!row.userId && <em className="ml-1 text-2xs not-italic text-amber-700">미등록</em>}</th>
                  {Array.from({ length: total }, (_, i) => {
                    const code = codeOf(row, i + 1);
                    const cabin = cabinOf(code);
                    const note = row.notes?.[i + 1];
                    return <td key={i} title={note} onClick={(e) => { e.stopPropagation(); setEditing({ row, day: i + 1 }); }} className={`break-keep hover:ring-2 hover:ring-inset hover:ring-[#243B5A] border-b border-r border-[#E2E5E9] p-0.5 font-semibold [overflow-wrap:anywhere] leading-tight ${codeStyle(code, restDay(i + 1))}`}>{cabin ? <>{cabin.ship}<br />{cabin.shift}</> : spacedCode(code)}{note && <span className="mx-auto mt-0.5 block w-fit rounded bg-amber-300 px-1 text-2xs leading-tight text-amber-950">비고</span>}</td>;
                  })}
                </tr>
              ))}
            </React.Fragment>)}</tbody>
          </table>
        </div>
      </>}

      {upload && data && <UploadDialog {...upload} people={people} retiredNames={retiredNames} data={data} onClose={() => setUpload(null)} onSaved={(saved) => { clearMyScheduleCache(); setUpload(null); setNotice(`${saved.length === 1 ? monthLabel(saved[0]) : `${saved.length}개월`} 근무표를 저장했습니다.`); void load(saved.includes(data.month) ? data.month : undefined); }} />}
      {managersOpen && data && <ManagersDialog data={data} people={people} onClose={() => setManagersOpen(false)} onSaved={() => { setManagersOpen(false); setNotice('근무표 권한을 저장했습니다.'); void load(data.month, true); }} />}
      {editing && data && !data.manager && <ViewDialog row={editing.row} day={editing.day} data={data} onClose={() => setEditing(null)} />}
      {editing && data?.manager && <EditDialog key={editing.row.id} row={editing.row} initialDay={editing.day} data={data} people={people} onClose={() => setEditing(null)} onSaved={(message) => { clearMyScheduleCache(); setEditing(null); setNotice(message); void load(data.month, true); }} />}
    </div>
  );
}
