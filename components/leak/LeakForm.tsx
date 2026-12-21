'use client';

// Leak 등록·수정 화면 (관리자). 사진은 위치/반응/결함 3장, 도면은 TK에 맞게 TK1 / TK2~4 / DF.

import React, { useMemo, useState } from 'react';
import { Camera, Loader2, Trash2, X } from 'lucide-react';
import { AppSelect } from '@/components/AppSelect';
import { TopLayer } from '@/components/TopLayer';
import LeakMap, { type LeakMapMarker } from '@/components/leak/LeakMap';
import {
  DEFECT_OPTIONS,
  LEAK_MAPS,
  LEAK_SLOTS,
  LEAK_SLOT_LABEL,
  SHIP_KIND_LABEL,
  WALL_OPTIONS,
  WELDING_OPTIONS,
  hasLeakMap,
  leakPhotoUrl,
  mapOfTank,
  mergeOptions,
  shipKindOf,
  type LeakPhoto,
  type LeakPhotoSlot,
  type LeakRecord,
  type LeakTank,
} from '@/lib/leak';

export type LeakShip = { ship_no: string; ship_name: string };

type SlotState = { keep?: LeakPhoto; file?: File; preview?: string; w?: number; h?: number };

async function compressLeakPhoto(file: File): Promise<{ file: File; w: number; h: number }> {
  if (!file.type.startsWith('image/')) throw new Error('이미지 파일만 등록할 수 있습니다.');
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = objectUrl;
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('이미지를 읽을 수 없습니다.'));
    });
    const maxSide = 1600;
    const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('사진 압축을 시작할 수 없습니다.');
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    let quality = 0.82;
    let blob: Blob | null = null;
    for (let i = 0; i < 7; i += 1) {
      blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob && blob.size <= 500 * 1024) break;
      quality = Math.max(0.45, quality - 0.07);
    }
    if (!blob || blob.size > 900 * 1024) throw new Error('사진 용량을 줄이지 못했습니다. 다른 사진을 선택해 주세요.');
    return {
      file: new File([blob], 'leak.jpg', { type: 'image/jpeg', lastModified: Date.now() }),
      w: canvas.width,
      h: canvas.height,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function ChipInput({
  label,
  value,
  onChange,
  options,
  placeholder,
  inputMode,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options?: string[];
  placeholder?: string;
  inputMode?: 'text' | 'numeric';
}) {
  return (
    <div>
      <label className="block text-[11px] font-semibold text-[#1F2937] mb-1">{label}</label>
      {options && (
        <div className="flex flex-wrap gap-1 mb-1">
          {options.map((o) => (
            <button
              key={o}
              type="button"
              onClick={() => onChange(value === o ? '' : o)}
              className={`min-h-[32px] px-2.5 rounded-md text-[11px] font-semibold border cursor-pointer ${
                value === o ? 'bg-[#243B5A] text-white border-[#243B5A]' : 'bg-white text-[#475569] border-[#CBD5E1]'
              }`}
            >
              {o}
            </button>
          ))}
        </div>
      )}
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        inputMode={inputMode}
        className="w-full min-h-[40px] px-2.5 rounded-lg border border-[#E2E5E9] bg-white text-xs text-[#1F2937] focus:border-[#243B5A] focus:outline-none"
      />
    </div>
  );
}

export default function LeakForm({
  ships,
  record,
  others,
  onClose,
  onSaved,
}: {
  ships: LeakShip[];
  record: LeakRecord | null; // null이면 신규 등록
  others: LeakRecord[]; // 도면에 흐리게 보여줄 다른 Leak
  onClose: () => void;
  onSaved: (rec: LeakRecord) => void;
}) {
  const [shipNo, setShipNo] = useState(record?.ship_no || '');
  const ship = ships.find((s) => s.ship_no === shipNo);
  const kind = shipKindOf(ship?.ship_name);
  const [tankPick, setTankPick] = useState<LeakTank | ''>(record?.tank || '');
  const tank: LeakTank | '' = ship ? (kind === 'LNG' ? (tankPick === 'DF' ? '' : tankPick) : 'DF') : '';
  const [official, setOfficial] = useState(record ? record.official : true);
  const [level, setLevel] = useState(record?.level || '');
  const [wall, setWall] = useState(record?.wall || '');
  const [welding, setWelding] = useState(record?.welding || '');
  const [defect, setDefect] = useState(record?.defect || '');
  const [leakValue, setLeakValue] = useState(record?.leak_value || '');
  const [note, setNote] = useState(record?.note || '');
  const [pos, setPos] = useState<{ x: number; y: number } | null>(
    record && record.map_x !== null && record.map_y !== null ? { x: record.map_x, y: record.map_y } : null,
  );
  const [posMap, setPosMap] = useState(record ? mapOfTank(record.tank) : null);
  const [slots, setSlots] = useState<Record<LeakPhotoSlot, SlotState>>(() => {
    const init = { location: {}, reaction: {}, defect: {} } as Record<LeakPhotoSlot, SlotState>;
    (record?.photos || []).forEach((p) => {
      init[p.slot] = { keep: p };
    });
    return init;
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const mapId = tank && hasLeakMap(kind) ? mapOfTank(tank) : null;
  const position = pos && posMap === mapId ? pos : null; // 도면이 바뀌면(TK1↔TK2~4) 위치를 다시 찍게 함

  const weldingOptions = useMemo(() => mergeOptions(WELDING_OPTIONS, others.map((o) => o.welding)), [others]);
  const defectOptions = useMemo(() => mergeOptions(DEFECT_OPTIONS, others.map((o) => o.defect)), [others]);

  const shipOptions = useMemo(
    () =>
      [...ships]
        .sort((a, b) => b.ship_no.localeCompare(a.ship_no))
        .map((s) => ({ value: s.ship_no, label: `${s.ship_no}  ·  ${s.ship_name || '-'}` })),
    [ships],
  );

  const refMarkers: LeakMapMarker[] = useMemo(() => {
    if (!mapId) return [];
    const list: LeakMapMarker[] = others
      .filter((o) => o.id !== record?.id && o.map_x !== null && o.map_y !== null && mapOfTank(o.tank) === mapId && (tank === 'DF' || o.tank === tank))
      .map((o) => ({ key: o.id, x: o.map_x!, y: o.map_y!, color: '#94A3B8', dim: true }));
    if (position) {
      list.push({ key: 'me', x: position.x, y: position.y, color: official ? '#E11D48' : '#F59E0B', selected: true, label: `S${shipNo || ''}`, dashed: !official });
    }
    return list;
  }, [others, record?.id, mapId, tank, position, official, shipNo]);

  const pickPhoto = async (slot: LeakPhotoSlot, file: File | undefined) => {
    if (!file) return;
    setError('');
    try {
      const c = await compressLeakPhoto(file);
      setSlots((prev) => {
        if (prev[slot].preview) URL.revokeObjectURL(prev[slot].preview!);
        return { ...prev, [slot]: { file: c.file, preview: URL.createObjectURL(c.file), w: c.w, h: c.h } };
      });
    } catch (e) {
      setError((e as Error)?.message || '사진을 처리하지 못했습니다.');
    }
  };

  const clearPhoto = (slot: LeakPhotoSlot) =>
    setSlots((prev) => {
      if (prev[slot].preview) URL.revokeObjectURL(prev[slot].preview!);
      return { ...prev, [slot]: {} };
    });

  const save = async () => {
    setError('');
    if (!ship) return setError('호선을 선택해 주세요.');
    if (!tank) return setError('TK를 선택해 주세요.');
    setBusy(true);
    try {
      const form = new FormData();
      const payload = {
        id: record?.id,
        ship_no: shipNo,
        tank,
        official,
        level,
        wall,
        welding,
        defect,
        leak_value: leakValue,
        note,
        map_x: position?.x ?? null,
        map_y: position?.y ?? null,
        keepPhotos: LEAK_SLOTS.map((s) => slots[s].keep).filter(Boolean),
      };
      form.append('data', JSON.stringify(payload));
      LEAK_SLOTS.forEach((s) => {
        const st = slots[s];
        if (st.file) {
          form.append(`photo_${s}`, st.file);
          form.append(`photo_${s}_w`, String(st.w || ''));
          form.append(`photo_${s}_h`, String(st.h || ''));
        }
      });
      const res = await fetch('/api/leaks', { method: record ? 'PATCH' : 'POST', body: form, credentials: 'same-origin' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || '저장하지 못했습니다.');
      onSaved(body.record as LeakRecord);
    } catch (e) {
      setError((e as Error)?.message || '저장하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <TopLayer>
      <div className="fixed inset-0 z-[1000] flex items-end sm:items-center justify-center bg-slate-900/40">
        <div
          role="dialog"
          aria-modal="true"
          aria-label={record ? 'Leak 수정' : 'Leak 등록'}
          className="w-full sm:max-w-xl max-h-[94vh] flex flex-col rounded-t-2xl sm:rounded-2xl bg-white shadow-[0_12px_32px_rgba(15,23,42,0.18)]"
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-[#E2E5E9]">
            <h3 className="text-sm font-bold text-[#1F2937]">{record ? 'Leak 수정' : 'Leak 등록'}</h3>
            <button type="button" aria-label="닫기" onClick={onClose} className="h-9 w-9 flex items-center justify-center rounded-lg text-[#64748B] hover:bg-slate-100 cursor-pointer">
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <div className="col-span-2 sm:col-span-1">
                <label className="block text-[11px] font-semibold text-[#1F2937] mb-1">호선 (등록된 호선)</label>
                <AppSelect
                  ariaLabel="호선 선택"
                  value={shipNo}
                  options={shipOptions}
                  placeholder="호선 선택"
                  onChange={(v) => setShipNo(v)}
                  className="w-full min-h-[40px] rounded-lg border border-[#E2E5E9] bg-[#F8FAFC] px-3 py-2 text-xs font-bold text-[#243B5A]"
                />
                {ship && <div className="mt-1 text-[10px] text-[#64748B]">구분: {SHIP_KIND_LABEL[kind]}</div>}
              </div>
              <div className="col-span-2 sm:col-span-1">
                <label className="block text-[11px] font-semibold text-[#1F2937] mb-1">구분</label>
                <div className="flex rounded-lg border border-[#E2E5E9] overflow-hidden">
                  {[true, false].map((v) => (
                    <button
                      key={String(v)}
                      type="button"
                      onClick={() => setOfficial(v)}
                      className={`flex-1 min-h-[40px] text-xs font-semibold cursor-pointer ${
                        official === v ? (v ? 'bg-[#243B5A] text-white' : 'bg-amber-500 text-white') : 'bg-white text-[#64748B]'
                      }`}
                    >
                      {v ? '공식' : '비공식'}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-[#1F2937] mb-1">TK</label>
              {!ship ? (
                <div className="text-[11px] text-[#94A3B8]">호선을 먼저 선택하세요.</div>
              ) : kind !== 'LNG' ? (
                <div className="text-xs font-semibold text-[#243B5A]">DF ({SHIP_KIND_LABEL[kind]}){hasLeakMap(kind) ? ' — DF He 도면 사용' : ''}</div>
              ) : (
                <div className="flex gap-1.5">
                  {(['TK1', 'TK2', 'TK3', 'TK4'] as LeakTank[]).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setTankPick(t)}
                      className={`flex-1 min-h-[40px] rounded-lg text-xs font-semibold border cursor-pointer ${
                        tank === t ? 'bg-[#243B5A] text-white border-[#243B5A]' : 'bg-white text-[#475569] border-[#CBD5E1]'
                      }`}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <ChipInput label="Lv." value={level} onChange={setLevel} placeholder="예: 0" inputMode="numeric" />
              <ChipInput label="Leak 값 (He 등, 선택)" value={leakValue} onChange={setLeakValue} placeholder="예: 5.7e-4" />
            </div>
            <ChipInput label="Wall" value={wall} onChange={setWall} options={WALL_OPTIONS} placeholder="예: C, D+G" />
            <ChipInput label="Welding Type" value={welding} onChange={setWelding} options={weldingOptions} placeholder="직접 입력하면 저장 후 칩으로 추가" />
            <ChipInput label="Defect Type" value={defect} onChange={setDefect} options={defectOptions} placeholder="직접 입력하면 저장 후 칩으로 추가" />
            <ChipInput label="비고" value={note} onChange={setNote} placeholder="예: 용접누락" />

            <div>
              <label className="block text-[11px] font-semibold text-[#1F2937] mb-1">사진 (위치 · 반응 · 결함)</label>
              <div className="grid grid-cols-3 gap-2">
                {LEAK_SLOTS.map((s) => {
                  const st = slots[s];
                  const src = st.preview || (st.keep ? leakPhotoUrl(st.keep.path) : '');
                  return (
                    <div key={s} className="rounded-lg border border-[#E2E5E9] overflow-hidden">
                      <div className="flex items-center justify-between px-1.5 py-1 bg-slate-50 border-b border-[#E2E5E9]">
                        <span className="text-[11px] font-semibold text-[#243B5A]">{LEAK_SLOT_LABEL[s]}</span>
                        {src && (
                          <button type="button" aria-label={`${LEAK_SLOT_LABEL[s]} 사진 지우기`} onClick={() => clearPhoto(s)} className="h-7 w-7 flex items-center justify-center rounded text-red-500 hover:bg-red-50 cursor-pointer">
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                      <label className="block aspect-[4/3] cursor-pointer bg-white">
                        {src ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={src} alt={`${LEAK_SLOT_LABEL[s]} 사진`} className="w-full h-full object-cover" />
                        ) : (
                          <span className="w-full h-full flex flex-col items-center justify-center gap-1 text-[#94A3B8] text-[10px]">
                            <Camera className="h-5 w-5" />
                            사진 선택
                          </span>
                        )}
                        <input type="file" accept="image/*" className="hidden" onChange={(e) => pickPhoto(s, e.target.files?.[0])} />
                      </label>
                    </div>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-[#1F2937] mb-1">
                도면 위치 {mapId ? `(${LEAK_MAPS[mapId].label} 도면 — 눌러서 ★ 찍기)` : ''}
              </label>
              {mapId ? (
                <LeakMap
                  mapId={mapId}
                  markers={refMarkers}
                  showLabels={false}
                  onMapClick={(x, y) => {
                    setPos({ x, y });
                    setPosMap(mapId);
                  }}
                  toolbarLeft={
                    position ? (
                      <button type="button" onClick={() => setPos(null)} className="min-h-[32px] px-2.5 rounded-lg border border-[#E2E5E9] text-[11px] text-[#64748B] cursor-pointer">
                        위치 지우기
                      </button>
                    ) : (
                      <span className="text-[10px] text-[#94A3B8]">회색 ★은 같은 TK의 다른 Leak</span>
                    )
                  }
                />
              ) : ship && !hasLeakMap(kind) ? (
                <div className="text-[11px] text-[#94A3B8]">DF NH3 도면은 아직 없습니다. 위치 없이 저장됩니다.</div>
              ) : (
                <div className="text-[11px] text-[#94A3B8]">호선과 TK를 고르면 도면이 나옵니다.</div>
              )}
            </div>
          </div>

          <div className="px-4 py-3 border-t border-[#E2E5E9] space-y-2">
            {error && <div className="text-[11px] text-red-600">{error}</div>}
            <div className="flex gap-2">
              <button type="button" onClick={onClose} disabled={busy} className="flex-1 min-h-[44px] rounded-lg border border-[#CBD5E1] text-xs font-semibold text-[#475569] cursor-pointer">
                취소
              </button>
              <button
                type="button"
                onClick={save}
                disabled={busy}
                className="flex-[2] min-h-[44px] rounded-lg bg-[#243B5A] hover:bg-[#1d3049] text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                {record ? '수정 저장' : '등록'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </TopLayer>
  );
}
