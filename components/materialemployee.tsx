'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import UsageMemoPicker, { rememberUsageMemo } from './UsageMemoPicker';
import { supabase } from '@/lib/supabase';
import { isReplacedItem } from '@/lib/calibration';
import type { AppUser, InventoryItem } from './MaterialManagement';

interface MaterialEmployeeProps {
  currentUser: AppUser;
  inventoryList: InventoryItem[];
  loadingInventory: boolean;
  fetchInventory: () => Promise<void>;
  fetchInventoryLogs: () => Promise<void>;
}

/** inventory_batch_items 중 아직 반납되지 않은(ISSUED) 기자재 */
interface OutRow {
  batch_id: string;
  inventory_id: string | number;
  item_code: string | null;
  item_name: string | null;
  quantity: number;
  issued_by: string | null;
  issued_at: string | null;
  memo: string | null;
  calibration: boolean;
}

type Mode = 'take' | 'back';
type Kind = '고정' | '소모성';

const VBT_TYPES = ['1L', '1S', '2L', '2S', 'FLAT'];
const DEFAULT_CATEGORIES: Record<Kind, string[]> = {
  고정: ['압력계', '가스측정기', 'VBT', '공구', '무선 배터리', '기타'],
  소모성: ['검사약품', '기밀', '기타'],
};

/** 압력계·VBT는 시리얼번호와 교정일을 항상 표시 */
function GaugeInfo({ item }: { item?: InventoryItem }) {
  if (!item || (item.category !== '압력계' && item.category !== 'VBT')) return null;
  const parts = String(item.sub_equipment || '').split('|').map(v => v.trim());
  const calDate = parts[0] || item.calibration_date || '';
  const nextDate = parts[1] || '';
  return (
    <span className="mt-1 block space-y-0.5 text-[13px]">
      <span className="block break-all font-semibold text-[#1F2937]">S/N {item.serial_number || item.code || '미등록'}</span>
      <span className="block text-amber-800">
        교정 {calDate || '미등록'}{nextDate && ` · 차기 ${nextDate}`}
      </span>
    </span>
  );
}

const rowKey = (row: OutRow) => `${row.batch_id}::${row.inventory_id}`;

const newBatchId = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `BATCH-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

/** 재고를 delta만큼 변경. 그 사이 다른 사람이 바꿨으면 실패시킨다. */
async function changeStock(id: string | number, delta: number, label: string) {
  const { data, error } = await supabase
    .from('inventory')
    .select('quantity, initial_quantity')
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error(`${label}: 자재 정보를 찾을 수 없습니다.`);

  const current = Number(data.quantity || 0);
  const next = current + delta;
  if (next < 0) throw new Error(`${label}: 재고가 부족합니다.`);
  const initial = data.initial_quantity === null ? NaN : Number(data.initial_quantity);
  if (delta > 0 && Number.isFinite(initial) && next > initial) {
    throw new Error(`${label}: 최초 보유수량을 초과합니다. 관리자에게 확인해주세요.`);
  }

  const { data: updated, error: updateError } = await supabase
    .from('inventory')
    .update({ quantity: next, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('quantity', current)
    .select('id');
  if (updateError) throw updateError;
  if (!updated || updated.length === 0) {
    throw new Error(`${label}: 재고를 변경하지 못했습니다. 새로고침 후 다시 시도해주세요.`);
  }
}

export default function MaterialEmployee({
  currentUser,
  inventoryList: allInventory = [],
  loadingInventory,
  fetchInventory,
}: MaterialEmployeeProps) {
  // 교정 때 교체되어 나간 자재는 보여주지 않습니다.
  const inventoryList = useMemo(() => allInventory.filter(item => !isReplacedItem(item)), [allInventory]);
  const me = currentUser?.name || '작업자';

  const [mode, setMode] = useState<Mode>('take');
  const [kind, setKind] = useState<Kind>('고정');
  const [category, setCategory] = useState<string | null>(null);
  const [vbt, setVbt] = useState('전체');
  const [query, setQuery] = useState('');
  const [categories, setCategories] = useState(DEFAULT_CATEGORIES);
  const [cart, setCart] = useState<Record<string, number>>({});
  const [outRows, setOutRows] = useState<OutRow[]>([]);
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const [checked, setChecked] = useState<string[]>([]);
  const [issues, setIssues] = useState<string[]>([]);
  const [memo, setMemo] = useState('');
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const fetchOutRows = useCallback(async () => {
    const { data, error } = await supabase
      .from('inventory_batch_items')
      .select('batch_id, inventory_id, item_code, item_name, quantity, issued_by, issued_at, memo')
      .eq('inventory_type', '고정')
      .eq('status', 'ISSUED')
      .order('issued_at', { ascending: false });
    if (error) {
      setMessage({ text: `미반납 목록 조회 실패: ${error.message}`, error: true });
      return;
    }

    // 교정 반출은 관리자 전용이므로 구분한다.
    const batchIds = Array.from(new Set((data || []).map((row: any) => row.batch_id)));
    let calibrationIds = new Set<string>();
    if (batchIds.length > 0) {
      const { data: logs, error: logError } = await supabase
        .from('inventory_logs')
        .select('batch_id, type')
        .ilike('type', '%교정 반출%')
        .limit(200);
      if (logError) {
        setMessage({ text: `교정 이력 조회 실패: ${logError.message}`, error: true });
        return;
      }
      // 교정 반출 이력만 짧은 조건으로 받아 와서 미반납 배치와 대조합니다. (URL에 수십 개의 ID를 나열하지 않음)
      const openBatchIds = new Set(batchIds.map(id => String(id)));
      calibrationIds = new Set((logs || [])
        .filter((log: any) => openBatchIds.has(String(log.batch_id)))
        .map((log: any) => String(log.batch_id)));
    }

    setOutRows((data || []).map((row: any) => ({ ...row, calibration: calibrationIds.has(String(row.batch_id)) })));
  }, []);

  // 재고가 바뀌면(실시간 갱신 포함) 미반납 목록도 다시 조회한다.
  useEffect(() => { void fetchOutRows(); }, [fetchOutRows, inventoryList]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from('inventory_subcategories')
        .select('inventory_type, name, sort_order')
        .in('inventory_type', ['고정', '소모성'])
        .order('sort_order', { ascending: true, nullsFirst: false });
      if (cancelled || error || !data) return;
      const pick = (type: Kind) => {
        const names = data.filter((row: any) => row.inventory_type === type).map((row: any) => String(row.name));
        return names.length ? names : DEFAULT_CATEGORIES[type];
      };
      setCategories({ 고정: pick('고정'), 소모성: pick('소모성') });
    })();
    return () => { cancelled = true; };
  }, []);

  const itemsOfKind = useMemo(() => inventoryList.filter(item => item.type === kind), [inventoryList, kind]);

  // '교정'은 제외하고, 목록에 없는 카테고리의 품목도 누락되지 않게 추가한다.
  const visibleCategories = useMemo(() => {
    const fromItems = itemsOfKind.map(item => item.category || '기타');
    return Array.from(new Set([...categories[kind], ...fromItems])).filter(name => name !== '교정');
  }, [categories, kind, itemsOfKind]);

  const keyword = query.trim().toLowerCase();
  const showHome = mode === 'take' && !keyword && !category;

  const takeItems = useMemo(() => {
    let list: InventoryItem[] = [];
    if (keyword) {
      list = inventoryList.filter(item =>
        (item.type === '고정' || item.type === '소모성') &&
        `${item.name || ''} ${item.code || ''} ${item.serial_number || ''}`.toLowerCase().includes(keyword));
    } else if (category) {
      list = itemsOfKind.filter(item => (item.category || '기타') === category);
      if (category === 'VBT' && vbt !== '전체') {
        list = list.filter(item => {
          const text = `${item.vbt_type || ''} ${item.name || ''} ${item.sub_equipment || ''}`.toUpperCase();
          return vbt === '기타' ? !VBT_TYPES.some(type => text.includes(type)) : text.includes(vbt);
        });
      }
    }
    return [...list].sort((a, b) =>
      `${a.name || ''} ${a.code || ''}`.localeCompare(`${b.name || ''} ${b.code || ''}`, 'ko', { numeric: true }));
  }, [keyword, category, vbt, inventoryList, itemsOfKind]);

  const backRows = outRows.filter(row => !row.calibration && (scope === 'all' || row.issued_by === me));
  const cartIds = Object.keys(cart);
  const checkedRows = outRows.filter(row => checked.includes(rowKey(row)));
  const proxyCount = checkedRows.filter(row => row.issued_by !== me).length;

  const resetView = () => { setCategory(null); setVbt('전체'); setQuery(''); setMessage(null); };

  const setQuantity = (item: InventoryItem, next: number) => {
    const id = String(item.id);
    const value = Math.max(0, Math.min(Number(item.quantity || 0), next));
    setMessage(null);
    setCart(prev => {
      const copy = { ...prev };
      if (value === 0) delete copy[id];
      else copy[id] = value;
      return copy;
    });
  };

  const toggleCheck = (key: string) => {
    setMessage(null);
    setChecked(prev => prev.includes(key) ? prev.filter(v => v !== key) : [...prev, key]);
    setIssues(prev => prev.filter(v => v !== key));
  };

  /** 한 종류(기자재 또는 소모품)를 한 묶음으로 불출 */
  const issueGroup = async (type: Kind, entries: { item: InventoryItem; quantity: number }[]) => {
    const batchId = newBatchId();
    const now = new Date().toISOString();
    const isGear = type === '고정';
    const memoText = memo.trim() || (isGear ? '기자재 불출' : '소모성 자재 사용');
    const total = entries.reduce((sum, e) => sum + e.quantity, 0);
    const firstName = entries[0].item.name || entries[0].item.code || '자재';
    const title = entries.length === 1 ? `${firstName} ${total}개` : `${firstName} 외 ${entries.length - 1}건`;
    const changed: typeof entries = [];
    let batchSaved = false;

    try {
      for (const entry of entries) {
        await changeStock(entry.item.id, -entry.quantity, entry.item.name || '자재');
        changed.push(entry);
      }

      const { error: batchError } = await supabase.from('inventory_batch_items').insert(
        entries.map(({ item, quantity }) => ({
          batch_id: batchId,
          inventory_id: item.id,
          inventory_type: type,
          item_code: item.code || null,
          item_name: item.name || null,
          quantity,
          issued_by: me,
          issued_at: now,
          status: isGear ? 'ISSUED' : 'USED',
          memo: memoText,
        })));
      if (batchError) throw batchError;
      batchSaved = true;

      const { error: logError } = await supabase.from('inventory_logs').insert([{
        inventory_id: null,
        item_name: `[${isGear ? '기자재 불출' : '소모성 사용'}] ${title}`,
        type: isGear ? '불출' : '소모성 사용',
        quantity: total,
        worker_name: me,
        issued_by: me,
        memo: `${memoText} / 총 ${total}개`,
        batch_id: batchId,
        is_new: true,
        created_at: now,
      }]);
      if (logError) throw logError;
    } catch (error) {
      // 중간에 실패하면 가능한 범위에서 되돌린다.
      if (batchSaved) await supabase.from('inventory_batch_items').delete().eq('batch_id', batchId);
      for (const entry of changed) {
        await changeStock(entry.item.id, entry.quantity, entry.item.name || '자재').catch(console.error);
      }
      throw error;
    }
  };

  const submitTake = async () => {
    for (const type of ['고정', '소모성'] as Kind[]) {
      const entries = inventoryList
        .filter(item => item.type === type && cart[String(item.id)] > 0)
        .map(item => ({ item, quantity: cart[String(item.id)] }));
      if (entries.length === 0) continue;
      await issueGroup(type, entries);
      // 처리된 품목은 바로 비워, 뒤에서 실패해도 두 번 불출되지 않게 한다.
      const done = new Set(entries.map(e => String(e.item.id)));
      setCart(prev => Object.fromEntries(Object.entries(prev).filter(([id]) => !done.has(id))));
    }
    rememberUsageMemo(memo);
    setMemo('');
    setMessage({ text: '가져가기 처리가 완료됐습니다.', error: false });
  };

  const saveIssueLogs = async (rows: OutRow[]) => {
    if (rows.length === 0) return;
    const now = new Date().toISOString();
    const { error } = await supabase.from('inventory_logs').insert(rows.map(row => ({
      inventory_id: row.inventory_id,
      item_code: row.item_code,
      item_name: row.item_name || '품목명 미확인',
      type: '이상알림',
      quantity: Number(row.quantity || 1),
      worker_name: me,
      issued_by: row.issued_by || '불출자 미기록',
      returned_by: me,
      memo: `${memo.trim() ? `${memo.trim()} / ` : ''}반납 시 이상(결함) 체크`,
      batch_id: row.batch_id,
      is_new: true,
      created_at: now,
    })));
    if (error) throw new Error(`반납은 됐지만 이상알림 저장에 실패했습니다: ${error.message}`);
  };

  /** 묶음 중 일부만 반납 */
  const returnOne = async (row: OutRow) => {
    const now = new Date().toISOString();
    const label = row.item_name || '자재';

    // 먼저 상태를 바꿔 두 사람이 동시에 반납해도 한 번만 처리되게 한다.
    const { data: claimed, error: claimError } = await supabase
      .from('inventory_batch_items')
      .update({ status: 'RETURNED', returned_by: me, returned_at: now })
      .eq('batch_id', row.batch_id)
      .eq('inventory_id', row.inventory_id)
      .eq('status', 'ISSUED')
      .select('inventory_id');
    if (claimError) throw claimError;
    if (!claimed || claimed.length === 0) throw new Error(`${label}: 이미 반납됐거나 권한이 없습니다.`);

    try {
      await changeStock(row.inventory_id, Number(row.quantity || 1), label);
    } catch (error) {
      await supabase
        .from('inventory_batch_items')
        .update({ status: 'ISSUED', returned_by: null, returned_at: null })
        .eq('batch_id', row.batch_id)
        .eq('inventory_id', row.inventory_id);
      throw error;
    }

    const { error: historyError } = await supabase.from('inventory_return_history').insert([{
      inventory_id: row.inventory_id,
      item_code: row.item_code,
      item_name: row.item_name,
      quantity: Number(row.quantity || 1),
      issued_by: row.issued_by || '불출자 미기록',
      returned_by: me,
      issued_at: row.issued_at,
      returned_at: now,
      memo: memo.trim() ? `${row.memo ? `${row.memo} / ` : ''}반납메모: ${memo.trim()}` : row.memo,
      created_at: now,
    }]);
    if (historyError) throw historyError;
  };

  const submitReturn = async () => {
    const batchIds = Array.from(new Set(checkedRows.map(row => row.batch_id)));

    for (const batchId of batchIds) {
      const selected = checkedRows.filter(row => row.batch_id === batchId);
      const flagged = selected.filter(row => issues.includes(rowKey(row)));

      const { data: allRows, error } = await supabase
        .from('inventory_batch_items')
        .select('status')
        .eq('batch_id', batchId);
      if (error) throw error;
      const untouchedAndFull =
        allRows?.length === selected.length && allRows.every((row: any) => row.status === 'ISSUED');

      if (untouchedAndFull) {
        // 묶음 전체 반납: 관리자 화면과 같은 DB 함수를 사용
        const { error: rpcError } = await supabase.rpc('return_inventory_batch', {
          p_batch_id: batchId,
          p_returned_by: me,
          p_memo: memo.trim() || null,
          p_has_issue: false,
        });
        if (rpcError) throw rpcError;
      } else {
        for (const row of selected) await returnOne(row);

        const { data: remaining, error: remainingError } = await supabase
          .from('inventory_batch_items')
          .select('inventory_id')
          .eq('batch_id', batchId)
          .eq('status', 'ISSUED');
        if (remainingError) throw remainingError;
        if ((remaining || []).length === 0) {
          const { error: logError } = await supabase
            .from('inventory_logs')
            .update({ type: '불출, 반납완료', returned_by: me, is_new: true, updated_at: new Date().toISOString() })
            .eq('batch_id', batchId)
            .eq('type', '불출');
          if (logError) throw logError;
        }
      }
      await saveIssueLogs(flagged);
    }

    setChecked([]);
    setIssues([]);
    setMemo('');
    setMessage({ text: '반납 처리가 완료됐습니다.', error: false });
  };

  const submit = async () => {
    if (busyRef.current) return;
    if (mode === 'take' && !memo.trim()) {
      setMessage({ text: '사용처(호선·구역·용도)를 선택하거나 메모를 입력해주세요.', error: true });
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setMessage(null);
    try {
      if (mode === 'take') await submitTake();
      else await submitReturn();
    } catch (error: any) {
      setMessage({ text: `처리 실패: ${error?.message || '알 수 없는 오류'}`, error: true });
      setChecked([]);
      setIssues([]);
    } finally {
      // 재고를 다시 받으면 미반납 목록은 effect에서 한 번만 갱신됩니다.
      await fetchInventory();
      busyRef.current = false;
      setBusy(false);
    }
  };

  const chip = (on: boolean) =>
    `min-h-11 rounded-full border px-4 text-sm font-bold ${on ? 'border-[#243B5A] bg-[#243B5A] text-white' : 'border-[#CBD5E1] bg-white text-[#374151]'}`;
  const stepper = 'h-11 w-11 rounded-full border border-[#243B5A] text-xl disabled:opacity-30';
  const hasAction = mode === 'take' ? cartIds.length > 0 : checkedRows.length > 0;

  return (
    <div className={`w-full max-w-xl mx-auto space-y-3 px-3 pt-3 text-[#1F2937] ${hasAction ? 'pb-40' : 'pb-4'}`}>
      <div className="grid grid-cols-2 gap-1 rounded-2xl bg-[#E9ECF1] p-1">
        {([['take', '가져가기'], ['back', '돌려놓기']] as [Mode, string][]).map(([value, label]) => (
          <button key={value} type="button" disabled={busy} aria-pressed={mode === value}
            onClick={() => { setMode(value); setMemo(''); resetView(); if (value === 'back') void fetchOutRows(); }}
            className={`min-h-[52px] rounded-xl text-base font-bold ${mode === value ? 'bg-[#243B5A] text-white' : 'text-[#374151]'}`}>
            {label}
          </button>
        ))}
      </div>

      {mode === 'take' ? (
        <>
          <input type="search" value={query} onChange={e => setQuery(e.target.value)}
            aria-label="품명 또는 번호 검색" placeholder="품명·번호로 바로 찾기"
            className="h-12 w-full rounded-xl border border-[#CBD5E1] bg-white px-4 text-base" />
          <div className="grid grid-cols-2 gap-2">
            {([['고정', '기자재'], ['소모성', '소모품']] as [Kind, string][]).map(([value, label]) => (
              <button key={value} type="button" aria-pressed={kind === value} className={chip(kind === value)}
                onClick={() => { setKind(value); resetView(); }}>{label}</button>
            ))}
          </div>
        </>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          {([['mine', '내가 가져간 것'], ['all', '전체 (대리 반납)']] as ['mine' | 'all', string][]).map(([value, label]) => (
            <button key={value} type="button" aria-pressed={scope === value} className={chip(scope === value)}
              onClick={() => { setScope(value); setChecked([]); setIssues([]); setMessage(null); }}>{label}</button>
          ))}
        </div>
      )}

      {message && (
        <p role="status" className={`rounded-xl px-4 py-3 text-sm font-semibold ${message.error ? 'bg-red-50 text-red-800' : 'bg-emerald-50 text-emerald-900'}`}>
          {message.text}
        </p>
      )}
      {loadingInventory && <p className="text-center text-sm text-[#56616F]">불러오는 중...</p>}

      {showHome && (
        <div className="grid grid-cols-2 gap-2">
          {visibleCategories.map(name => (
            <button key={name} type="button" onClick={() => { setCategory(name); setVbt('전체'); }}
              className="flex h-[88px] flex-col justify-between rounded-2xl border border-[#E2E5E9] bg-white p-3.5 text-left">
              <span className="text-base font-bold">{name}</span>
              <span className="text-[13px] text-[#56616F]">{itemsOfKind.filter(i => (i.category || '기타') === name).length}건</span>
            </button>
          ))}
        </div>
      )}

      {mode === 'take' && !keyword && category && (
        <>
          <button type="button" onClick={() => setCategory(null)} className="min-h-11 rounded-xl bg-[#E9ECF1] px-4 text-sm font-bold text-[#243B5A]">
            ← {category}
          </button>
          {category === 'VBT' && (
            <div className="flex flex-wrap gap-1.5">
              {['전체', ...VBT_TYPES, '기타'].map(type => (
                <button key={type} type="button" aria-pressed={vbt === type} className={chip(vbt === type)} onClick={() => setVbt(type)}>{type}</button>
              ))}
            </div>
          )}
        </>
      )}

      {mode === 'take' && takeItems.map(item => {
        const id = String(item.id);
        const stock = Number(item.quantity || 0);
        const quantity = cart[id] || 0;
        const isGear = item.type === '고정';
        const holders = outRows.filter(row => String(row.inventory_id) === id);
        const holderText = holders.some(row => row.calibration)
          ? '교정 중'
          : holders.length ? `${Array.from(new Set(holders.map(row => row.issued_by || '미기록'))).join(', ')} 사용 중` : '';
        return (
          <div key={id} className={`flex items-center justify-between gap-2 rounded-2xl border border-[#E2E5E9] px-3.5 py-2.5 ${quantity ? 'bg-[#EEF4FF]' : 'bg-white'}`}>
            <div className="min-w-0">
              <p className="break-words text-base font-bold">{item.name || item.code}</p>
              <p className="text-xs text-[#4B5563]">
                {[item.code, item.vbt_type, item.location, `재고 ${stock} ${item.unit || 'EA'}`, holderText].filter(Boolean).join(' · ')}
              </p>
              <GaugeInfo item={item} />
            </div>
            {isGear && stock <= 1 ? (
              <button type="button" disabled={busy || stock < 1} aria-pressed={quantity > 0}
                onClick={() => setQuantity(item, quantity ? 0 : 1)}
                className={`min-h-11 min-w-[72px] shrink-0 rounded-full border px-3 text-sm font-bold ${
                  stock < 1 ? 'border-[#CBD5E1] bg-[#E9ECF1] text-[#4B5563]' : quantity ? 'border-[#243B5A] bg-[#243B5A] text-white' : 'border-[#243B5A] bg-white text-[#243B5A]'}`}>
                {stock < 1 ? '없음' : quantity ? '담김' : '담기'}
              </button>
            ) : (
              <div className="flex shrink-0 items-center gap-1.5">
                <button type="button" aria-label="수량 줄이기" disabled={busy || quantity === 0} onClick={() => setQuantity(item, quantity - 1)} className={`${stepper} bg-white text-[#243B5A]`}>−</button>
                <input type="text" inputMode="numeric" pattern="[0-9]*" aria-label={`${item.name || item.code} 수량 입력`}
                  value={quantity || ''} placeholder="0" disabled={busy || stock < 1}
                  onFocus={e => e.target.select()}
                  onChange={e => setQuantity(item, Number(e.target.value.replace(/\D/g, '')))}
                  className="h-11 w-16 rounded-lg border border-[#CBD5E1] bg-white text-center text-base font-bold" />
                <button type="button" aria-label="수량 늘리기" disabled={busy || quantity >= stock} onClick={() => setQuantity(item, quantity + 1)} className={`${stepper} bg-[#243B5A] text-white`}>+</button>
              </div>
            )}
          </div>
        );
      })}

      {mode === 'back' && backRows.map(row => {
        const key = rowKey(row);
        const on = checked.includes(key);
        const bad = issues.includes(key);
        return (
          <div key={key} className="overflow-hidden rounded-2xl border border-[#E2E5E9] bg-white">
            <label className={`flex min-h-16 items-center gap-3 px-3.5 py-2.5 ${on ? 'bg-[#EEF4FF]' : ''}`}>
              <input type="checkbox" checked={on} disabled={busy} onChange={() => toggleCheck(key)} className="h-6 w-6 shrink-0 accent-[#243B5A]" />
              <span className="min-w-0">
                <span className="block break-words text-base font-bold">{row.item_name || row.item_code}</span>
                <span className="block text-xs text-[#4B5563]">
                  {[row.item_code, `${row.quantity}개`, row.issued_by, row.issued_at && new Date(row.issued_at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }), row.memo].filter(Boolean).join(' · ')}
                </span>
                <GaugeInfo item={inventoryList.find(i => String(i.id) === String(row.inventory_id))} />
              </span>
            </label>
            {on && (
              <button type="button" aria-pressed={bad} onClick={() => setIssues(prev => bad ? prev.filter(v => v !== key) : [...prev, key])}
                className={`min-h-11 w-full border-t border-[#E2E5E9] text-sm font-semibold ${bad ? 'bg-red-50 text-red-800' : 'text-[#4B5563]'}`}>
                {bad ? '이상 있음으로 표시됨' : '이상이 있으면 여기를 누르세요'}
              </button>
            )}
          </div>
        );
      })}

      {!loadingInventory && !showHome && (mode === 'take' ? takeItems.length : backRows.length) === 0 && (
        <p className="py-6 text-center text-sm text-[#56616F]">표시할 품목이 없습니다.</p>
      )}

      {hasAction && (
        <div className="fixed inset-x-3 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-40 mx-auto max-w-xl space-y-2 rounded-2xl border border-[#D8DEE8] bg-white p-3 shadow-lg md:bottom-3 md:left-60">
          {mode === 'take' ? (
            <div className="max-h-[38vh] overflow-y-auto">
              <UsageMemoPicker value={memo} onChange={setMemo} large />
            </div>
          ) : (
            <input type="text" value={memo} onChange={e => setMemo(e.target.value)} aria-label="메모" placeholder="메모 (선택) 예: 2번 탱크"
              className="h-11 w-full rounded-lg border border-[#CBD5E1] px-3 text-base" />
          )}
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => { setCart({}); setChecked([]); setIssues([]); }}
              className="min-h-[52px] rounded-xl border border-[#CBD5E1] px-4 text-sm text-[#4B5563]">해제</button>
            <button type="button" disabled={busy} onClick={() => void submit()}
              className="min-h-[52px] flex-1 rounded-xl bg-[#243B5A] text-base font-bold text-white disabled:opacity-50">
              {busy ? '처리 중...' : mode === 'take'
                ? `${cartIds.length}개 품목 가져가기`
                : `${checkedRows.length}건 돌려놓기${proxyCount ? ` (대리 ${proxyCount}건)` : ''}`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
