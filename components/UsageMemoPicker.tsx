'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { supabase } from '@/lib/supabase';

/**
 * 자재 불출/사용 시 "어디에 썼는지"를 호선 + 구역 + 용도 칩으로 입력하는 공용 컴포넌트.
 * - 결과는 `S8238 TK1 RLP VBT 추가메모` 형식의 문자열 하나로 value(메모)에 들어갑니다. (DB 컬럼 추가 없음)
 * - 칩 목록은 task_chip_options 테이블(kind: mat_ship / mat_zone / mat_use)에 저장합니다. 화면을 처음 쓸 때 1회만 조회합니다.
 * - 칩 편집(추가/삭제)은 isAdmin 일 때만 보입니다.
 * - 최근 사용처는 브라우저(localStorage)에만 저장하므로 DB 호출이 늘지 않습니다.
 */

type Kind = 'mat_ship' | 'mat_zone' | 'mat_use';
type Row = { id: string; kind: string; label: string; sort_order: number };

const SEED = '__seeded__';
const RECENT_KEY = 'matUsageRecent';

const DEFAULTS: Record<Kind, string[]> = {
  mat_ship: [],
  mat_zone: ['DF', 'TK1', 'TK2', 'TK3', 'TK4'],
  mat_use: ['캐빈사용', 'RLP VBT', 'L/D VBT', 'U/F'],
};

const GROUPS: { kind: Kind; title: string; placeholder: string }[] = [
  { kind: 'mat_ship', title: '호선', placeholder: '예: S8238' },
  { kind: 'mat_zone', title: '구역', placeholder: '예: TK5' },
  { kind: 'mat_use', title: '용도', placeholder: '예: 야간 패트롤' },
];

// 화면을 여러 번 열어도 DB는 한 번만 조회합니다.
let rowsCache: Row[] | null = null;
let rowsPromise: Promise<Row[]> | null = null;

async function loadRows(): Promise<Row[]> {
  if (rowsCache) return rowsCache;
  if (!rowsPromise) {
    rowsPromise = (async () => {
      const { data, error } = await supabase
        .from('task_chip_options')
        .select('id, kind, label, sort_order')
        .in('kind', ['mat_ship', 'mat_zone', 'mat_use'])
        .order('sort_order', { ascending: true });
      if (error) throw error;
      rowsCache = (data || []) as Row[];
      return rowsCache;
    })().finally(() => { rowsPromise = null; });
  }
  return rowsPromise;
}

function readRecent(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((v: unknown) => typeof v === 'string').slice(0, 5) : [];
  } catch {
    return [];
  }
}

/** 불출/사용이 성공했을 때 호출하면 "최근 사용처" 칩에 나타납니다. */
export function rememberUsageMemo(memo: string) {
  const text = memo.trim();
  if (!text) return;
  try {
    const next = [text, ...readRecent().filter(v => v !== text)].slice(0, 5);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // 저장소를 쓸 수 없는 환경에서는 최근 목록만 건너뜁니다.
  }
}

const chipClass = (selected: boolean) =>
  `rounded-full border px-3 py-2 text-xs font-semibold transition-colors ${selected ? 'border-[#243B5A] bg-[#243B5A] text-white' : 'border-[#E2E5E9] bg-white text-[#475569] active:bg-[#F5F6F8]'}`;

export default function UsageMemoPicker({
  value,
  onChange,
  isAdmin = false,
  large = false,
}: {
  value: string;
  onChange: (memo: string) => void;
  isAdmin?: boolean;
  /** 직원 화면처럼 터치 영역을 크게 */
  large?: boolean;
}) {
  const [rows, setRows] = useState<Row[]>(rowsCache || []);
  const [tableOk, setTableOk] = useState(true);
  const [tableError, setTableError] = useState('');
  const [ship, setShip] = useState('');
  const [zone, setZone] = useState('');
  const [use, setUse] = useState('');
  const [extra, setExtra] = useState('');
  const [editing, setEditing] = useState(false);
  const [newLabels, setNewLabels] = useState<Record<Kind, string>>({ mat_ship: '', mat_zone: '', mat_use: '' });
  const [recent, setRecent] = useState<string[]>([]);
  const lastEmitted = useRef('');

  useEffect(() => {
    let alive = true;
    setRecent(readRecent());
    loadRows()
      .then(data => { if (alive) setRows(data); })
      .catch((error: any) => {
        if (!alive) return;
        setTableOk(false); // 테이블을 쓸 수 없으면 기본 칩만 사용
        setTableError(String(error?.message || error?.code || ''));
      });
    return () => { alive = false; };
  }, []);

  const chipList = (kind: Kind) => {
    const kindRows = rows.filter(r => r.kind === kind);
    if (kindRows.length === 0) return DEFAULTS[kind];
    return kindRows.filter(r => r.label !== SEED).sort((a, b) => a.sort_order - b.sort_order).map(r => r.label);
  };
  const lists = useMemo(
    () => ({ mat_ship: chipList('mat_ship'), mat_zone: chipList('mat_zone'), mat_use: chipList('mat_use') }),
    [rows] // eslint-disable-line react-hooks/exhaustive-deps
  );

  const emit = (nextShip: string, nextZone: string, nextUse: string, nextExtra: string) => {
    const text = [nextShip, nextZone, nextUse, nextExtra.trim()].filter(Boolean).join(' ');
    lastEmitted.current = text;
    onChange(text);
  };

  // 부모가 메모를 비우면(저장 완료 등) 선택도 함께 비웁니다.
  useEffect(() => {
    if (value === '' && lastEmitted.current !== '') {
      setShip(''); setZone(''); setUse(''); setExtra('');
      lastEmitted.current = '';
    }
  }, [value]);

  const pick = (kind: Kind, label: string) => {
    if (kind === 'mat_ship') { const next = ship === label ? '' : label; setShip(next); emit(next, zone, use, extra); }
    if (kind === 'mat_zone') { const next = zone === label ? '' : label; setZone(next); emit(ship, next, use, extra); }
    if (kind === 'mat_use') { const next = use === label ? '' : label; setUse(next); emit(ship, zone, next, extra); }
  };

  // 최근 사용처 문자열을 호선/구역/용도 칩으로 다시 분해합니다.
  const applyRecent = (text: string) => {
    let rest = text.trim();
    const take = (kind: Kind) => {
      const hit = [...lists[kind]].sort((a, b) => b.length - a.length).find(label => rest.startsWith(label) && (rest.length === label.length || rest[label.length] === ' '));
      if (!hit) return '';
      rest = rest.slice(hit.length).trim();
      return hit;
    };
    const nextShip = take('mat_ship');
    const nextZone = take('mat_zone');
    const nextUse = take('mat_use');
    setShip(nextShip); setZone(nextZone); setUse(nextUse); setExtra(rest);
    emit(nextShip, nextZone, nextUse, rest);
  };

  const addChip = async (kind: Kind) => {
    const raw = newLabels[kind].trim();
    const label = kind === 'mat_ship' ? raw.toUpperCase() : raw;
    if (!label) return;
    if (lists[kind].includes(label)) { setNewLabels(prev => ({ ...prev, [kind]: '' })); return; }
    const kindRows = rows.filter(r => r.kind === kind);
    const seeds = kindRows.length === 0 ? [SEED, ...DEFAULTS[kind]] : [];
    const startOrder = kindRows.reduce((max, r) => Math.max(max, r.sort_order), -1) + 1;
    const payload = [...seeds, label].map((l, i) => ({ kind, label: l, sort_order: startOrder + i }));
    const { data, error } = await supabase.from('task_chip_options').insert(payload).select('id, kind, label, sort_order');
    if (error) { setTableError(error.message); setTableOk(false); return; }
    const next = [...rows, ...((data || []) as Row[])];
    rowsCache = next;
    setRows(next);
    setTableOk(true);
    setNewLabels(prev => ({ ...prev, [kind]: '' }));
  };

  const removeChip = async (kind: Kind, label: string) => {
    const kindRows = rows.filter(r => r.kind === kind);
    if (kindRows.length === 0) {
      const payload = [SEED, ...DEFAULTS[kind].filter(d => d !== label)].map((l, i) => ({ kind, label: l, sort_order: i }));
      const { data, error } = await supabase.from('task_chip_options').insert(payload).select('id, kind, label, sort_order');
      if (error) { setTableError(error.message); setTableOk(false); return; }
      const next = [...rows, ...((data || []) as Row[])];
      rowsCache = next;
      setRows(next);
      return;
    }
    const target = kindRows.find(r => r.label === label);
    if (!target) return;
    const { error } = await supabase.from('task_chip_options').delete().eq('id', target.id);
    if (error) { setTableError(error.message); setTableOk(false); return; }
    const next = rows.filter(r => r.id !== target.id);
    rowsCache = next;
    setRows(next);
    if (kind === 'mat_ship' && ship === label) { setShip(''); emit('', zone, use, extra); }
    if (kind === 'mat_zone' && zone === label) { setZone(''); emit(ship, '', use, extra); }
    if (kind === 'mat_use' && use === label) { setUse(''); emit(ship, zone, '', extra); }
  };

  const selected: Record<Kind, string> = { mat_ship: ship, mat_zone: zone, mat_use: use };
  const sizeClass = large ? 'text-sm py-2.5' : '';

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-bold text-[#64748B]">사용처</span>
        {isAdmin && (
          <button type="button" onClick={() => setEditing(v => !v)} className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${editing ? 'bg-[#243B5A] text-white' : 'text-[#2563EB] hover:underline'}`}>
            {editing ? '편집 완료' : '칩 편집'}
          </button>
        )}
      </div>

      {!editing && recent.length > 0 && (
        <div className="space-y-1">
          <span className="text-[10px] font-semibold text-[#94A3B8]">최근</span>
          <div className="flex flex-wrap gap-1.5">
            {recent.map(text => (
              <button key={text} type="button" onClick={() => applyRecent(text)} className="rounded-full border border-dashed border-[#94A3B8] bg-[#F8FAFC] px-3 py-2 text-xs font-semibold text-[#475569] active:bg-[#E8EEF6]">{text}</button>
            ))}
          </div>
        </div>
      )}

      {GROUPS.map(group => (
        <div key={group.kind} className="space-y-1">
          <span className="text-[10px] font-semibold text-[#94A3B8]">{group.title}</span>
          <div className="flex flex-wrap gap-1.5">
            {lists[group.kind].map(label => editing ? (
              <span key={label} className="inline-flex items-center gap-1 rounded-full border border-[#E2E5E9] bg-white py-1 pl-3 pr-1.5 text-xs font-semibold text-[#475569]">
                {label}
                <button type="button" aria-label={`${label} 삭제`} onClick={() => void removeChip(group.kind, label)} className="flex h-5 w-5 items-center justify-center rounded-full text-red-600 hover:bg-red-50"><X className="h-3 w-3" /></button>
              </span>
            ) : (
              <button key={label} type="button" onClick={() => pick(group.kind, label)} className={`${chipClass(selected[group.kind] === label)} ${sizeClass}`}>{label}</button>
            ))}
            {lists[group.kind].length === 0 && (
              <span className="px-1 text-[11px] text-[#94A3B8]">{isAdmin ? '칩 편집에서 추가하세요.' : '아래 입력칸에 직접 적어주세요.'}</span>
            )}
          </div>
          {editing && (
            <div className="flex gap-1.5">
              <input
                type="text"
                value={newLabels[group.kind]}
                onChange={e => setNewLabels(prev => ({ ...prev, [group.kind]: e.target.value }))}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void addChip(group.kind); } }}
                placeholder={group.placeholder}
                className="h-9 w-full rounded-md border border-[#E2E5E9] bg-[#F5F6F8] px-2.5 text-xs"
              />
              <button type="button" onClick={() => void addChip(group.kind)} className="shrink-0 rounded-md bg-[#243B5A] px-3 text-xs font-semibold text-white">추가</button>
            </div>
          )}
        </div>
      ))}

      {editing && !tableOk && (
        <p className="rounded-md bg-red-50 px-2.5 py-2 text-[11px] text-red-700">칩을 저장하지 못했습니다. task_chip_options 테이블 권한을 확인해 주세요.{tableError ? ` (${tableError})` : ''}</p>
      )}

      {!editing && (
        <input
          type="text"
          value={extra}
          onChange={e => { setExtra(e.target.value); emit(ship, zone, use, e.target.value); }}
          placeholder="추가 메모 (선택) 칩에 없으면 여기에 직접 입력"
          className={`w-full rounded-md border border-[#E2E5E9] bg-[#F5F6F8] px-2.5 text-[#1F2937] ${large ? 'h-11 text-base' : 'py-2 text-xs'}`}
        />
      )}

      {!editing && value.trim() !== '' && (
        <p className="rounded-md bg-[#F1F5F9] px-2.5 py-1.5 text-[11px] text-[#475569]">기록될 메모: <strong className="text-[#1F2937]">{value}</strong></p>
      )}
    </div>
  );
}
