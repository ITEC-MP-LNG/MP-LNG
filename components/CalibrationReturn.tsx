'use client';

// 교정 반입: 돌아온 자재의 시리얼만 적으면 같은 자재 / 교체품 / 예전에 쓰던 자재를 구분해 처리합니다.
import { useRef, useState } from 'react';
import { X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { isReplacedItem, markReplaced, nextYear, serialKey } from '@/lib/calibration';
import CalendarDatePicker from '@/components/CalendarDatePicker';

/* eslint-disable @typescript-eslint/no-explicit-any */
export default function CalibrationReturn({ item, allItems, userName, onClose, onDone, notify }: {
  item: any;
  /** '교체됨' 자재까지 포함한 전체 목록 */
  allItems: any[];
  userName: string;
  onClose: () => void;
  /** 저장 후 목록 새로고침. 새로 등록된 자재면 그 이름을 넘깁니다. */
  onDone: (newItemName?: string) => Promise<void>;
  notify: (message: string) => void;
}) {
  const oldSerial = String(item.serial_number || '').trim();
  const [same, setSame] = useState(false);
  const [serial, setSerial] = useState('');
  const [name, setName] = useState(String(item.name || ''));
  const [calDate, setCalDate] = useState('');
  const [nextDate, setNextDate] = useState('');
  const [hasIssue, setHasIssue] = useState(false);
  const [memo, setMemo] = useState('');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const key = serialKey(serial);
  const isSame = same || (Boolean(key) && key === serialKey(oldSerial));
  const found = isSame || !key ? undefined : allItems.find(row => row.type === '고정' && row.id !== item.id && serialKey(row.serial_number) === key);
  const inUse = found && !isReplacedItem(found) ? found : undefined;
  const revived = found && isReplacedItem(found) ? found : undefined;
  const isNew = !isSame && Boolean(key) && !found;

  const save = async () => {
    if (!isSame && !key) return notify('돌아온 자재의 시리얼을 적어주세요.');
    if (inUse) return notify('이미 등록되어 있는 시리얼입니다. 번호를 확인해주세요.');
    if (isNew && !name.trim()) return notify('자재명을 입력해주세요.');
    if (!calDate) return notify('교정일을 입력해주세요.');
    if (nextDate && nextDate < calDate) return notify('차기 교정일이 교정일보다 빠릅니다.');

    const now = new Date().toISOString();
    const dates = nextDate ? `${calDate} | ${nextDate}` : calDate;
    const { data: openLog, error: logFindError } = await supabase
      .from('inventory_logs').select('id, memo, batch_id, issued_by, worker_name')
      .eq('inventory_id', item.id).eq('type', '교정 반출')
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (logFindError) throw logFindError;
    if (!openLog) return notify('교정 반출 기록이 없습니다. 교정 반출을 먼저 등록해주세요.');

    // 아직 나가 있는 상태일 때만 바꿉니다. 다른 관리자가 먼저 처리했으면 0건이 됩니다.
    const total = Number(item.initial_quantity ?? 1);
    const sentRow = supabase.from('inventory')
      .update(isSame
        ? { quantity: 1, sub_equipment: dates, updated_at: now }
        : { initial_quantity: 0, sub_equipment: markReplaced(item.sub_equipment), updated_at: now })
      .eq('id', item.id).eq('quantity', 0);
    const { data: changed, error: oldError } = await (item.initial_quantity == null ? sentRow.is('initial_quantity', null) : sentRow.eq('initial_quantity', total)).select('id');
    if (oldError) throw oldError;
    if (!changed?.length) {
      notify('이미 반입 처리되었거나 수량이 바뀐 자재입니다. 목록을 다시 확인해주세요.');
      return onDone();
    }

    let receivedId = item.id;
    let received = item;
    if (!isSame) {
      const arrived = { quantity: 1, initial_quantity: 1, sub_equipment: dates, location: item.location, updated_at: now };
      const query = revived
        ? supabase.from('inventory').update(arrived).eq('id', revived.id)
        : supabase.from('inventory').insert([{
            ...arrived, type: item.type, code: item.code, name: name.trim(), category: item.category,
            vbt_type: item.vbt_type || null, serial_number: serial.trim(), unit: item.unit, min_quantity: item.min_quantity || 0,
          }]);
      const { data: row, error } = await query.select('id, name, code').single();
      if (error || !row) {
        // 새 자재가 저장되지 않으면 옛 자재를 '교정 중'으로 되돌립니다.
        await supabase.from('inventory').update({ initial_quantity: item.initial_quantity ?? null, sub_equipment: item.sub_equipment ?? null }).eq('id', item.id);
        throw error || new Error('새 자재를 저장하지 못했습니다.');
      }
      receivedId = row.id;
      received = row;
    }

    const swap = isSame ? '' : `교정 교체: ${oldSerial || '시리얼 없음'} → ${serial.trim()}`;
    const join = (...parts: unknown[]) => parts.map(part => String(part || '').trim()).filter(Boolean).join(' / ') || null;
    const results = [
      await supabase.from('inventory_logs').insert([{
        inventory_id: receivedId, item_code: received.code || null, item_name: received.name, quantity: 1,
        type: hasIssue ? '교정 반입, 이상알림' : '교정 반입', worker_name: userName,
        issued_by: openLog.issued_by || openLog.worker_name || '불출자 미기록', returned_by: userName,
        memo: join(swap, memo), batch_id: openLog.batch_id || null, is_new: true, created_at: now,
      }]),
      await supabase.from('inventory_logs').update({ type: '교정 반출, 교정 반입완료', returned_by: userName, memo: join(openLog.memo, swap), updated_at: now }).eq('id', openLog.id),
      ...(openLog.batch_id ? [await supabase.from('inventory_batch_items').update({ status: 'RETURNED', returned_by: userName, returned_at: now })
        .eq('batch_id', openLog.batch_id).eq('inventory_id', item.id).eq('status', 'ISSUED')] : []),
    ];
    const logError = results.find(result => result.error)?.error;
    notify(logError
      ? `자재는 반입됐지만 이력 저장에 실패했습니다: ${logError.message}`
      : isSame ? '교정 반입이 완료되었습니다.' : `교체 반입이 완료되었습니다. (${serial.trim()})`);
    await onDone(isNew ? name.trim() : undefined);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await save();
    } catch (error: any) {
      notify('교정 반입 처리에 실패했습니다: ' + (error?.message || '알 수 없는 오류'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const label = 'mb-1 block font-semibold text-[#64748B]';
  const input = 'w-full rounded-md border border-[#E2E5E9] bg-[#F5F6F8] px-2.5 py-2.5 text-[#1F2937]';
  const star = <span className="text-red-500">*</span>;
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-slate-900/40 backdrop-blur-xs sm:items-center sm:p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="교정 반입" onClick={event => event.stopPropagation()}
        className="flex max-h-[92dvh] w-full max-w-md flex-col rounded-t-2xl border border-[#E2E5E9] bg-white text-[#1F2937] shadow-2xl sm:rounded-xl">
        <div className="flex items-start justify-between gap-2 border-b border-[#E2E5E9] px-4 py-3">
          <div className="min-w-0">
            <h3 className="text-sm font-bold">교정 반입</h3>
            <p className="mt-0.5 break-words text-xs text-[#64748B]">보낸 자재: {item.name} · {oldSerial || '시리얼 없음'}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="닫기"><X className="h-4 w-4" /></button>
        </div>
        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col text-xs">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
            <div>
              <label htmlFor="calibration-serial" className={label}>돌아온 자재의 시리얼 {star}</label>
              <input id="calibration-serial" type="text" autoComplete="off" value={same ? oldSerial : serial} placeholder="실물에 적힌 번호"
                onChange={event => { setSame(false); setSerial(event.target.value); }} className={input} />
              <button type="button" aria-pressed={isSame} onClick={() => { setSame(!same); setSerial(''); }}
                className={`mt-2 min-h-11 w-full rounded-lg border text-xs font-bold ${isSame ? 'border-[#243B5A] bg-[#243B5A] text-white' : 'border-[#CBD5E1] bg-white text-[#243B5A]'}`}>
                보낸 것과 같은 자재가 왔어요
              </button>
              <p role="status" className={`mt-2 rounded-lg px-3 py-2 font-semibold empty:hidden ${inUse ? 'bg-red-50 text-red-700' : 'bg-[#EEF4FB] text-[#243B5A]'}`}>
                {inUse ? `이미 등록되어 있는 시리얼입니다. (${inUse.name})`
                  : isSame ? '같은 자재입니다. 수량을 되돌리고 교정일만 바꿉니다.'
                  : revived ? `예전에 쓰던 자재입니다. (${revived.name}) 다시 목록에 올리고, 보낸 자재는 목록에서 내립니다.`
                  : isNew ? '다른 자재입니다. 새로 등록하고, 보낸 자재는 목록에서 내립니다.' : null}
              </p>
            </div>
            {isNew && (
              <div>
                <label htmlFor="calibration-name" className={label}>자재명 {star}</label>
                <input id="calibration-name" type="text" value={name} onChange={event => setName(event.target.value)} className={input} />
                <p className="mt-1 text-2xs text-[#64748B]">분류·단위·위치는 보낸 자재와 같게 등록됩니다.</p>
              </div>
            )}
            <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2">
              <div>
                <CalendarDatePicker value={calDate} onChange={value => { setCalDate(value); setNextDate(nextYear(value)); }} label="교정일 *" className={input} />
              </div>
              <div>
                <CalendarDatePicker value={nextDate} onChange={setNextDate} label="차기 교정일" className={input} />
              </div>
            </div>
            <label className="flex min-h-11 cursor-pointer items-center gap-2 font-semibold text-[#475569]">
              <input type="checkbox" checked={hasIssue} onChange={event => setHasIssue(event.target.checked)} className="h-4 w-4 accent-[#243B5A]" />
              장비에 이상이 있음
            </label>
            <div>
              <label htmlFor="calibration-memo" className={label}>메모 (선택)</label>
              <input id="calibration-memo" type="text" value={memo} onChange={event => setMemo(event.target.value)} className={input} />
            </div>
          </div>
          <div className="border-t border-[#E2E5E9] px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
            <button type="submit" disabled={saving || Boolean(inUse)} className="min-h-11 w-full rounded-lg bg-[#243B5A] text-xs font-bold text-white disabled:opacity-50">
              {saving ? '저장 중...' : isSame || (!key) ? '반입 완료' : '교체해서 반입'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
