'use client';

// Status > Leak 현황 (관리자 전용)
// - 데이터: public/leak/leak-data.json (엑셀 'Leak 목록.xlsx' + 'DF Leak Map.xlsx'에서 변환한 정적 파일)
// - 도면: public/leak/maps/*.svg (TK1 / TK2~4 공통 / DF), 사진: public/leak/photos/*.jpg
// - Supabase 호출 없음: 탭을 열 때 정적 JSON 한 번만 불러옵니다.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Image as ImageIcon, MapPin, Minus, Plus, Search, X } from 'lucide-react';
import { AppSelect } from '@/components/AppSelect';
import { TopLayer } from '@/components/TopLayer';

type MapId = 'TK1' | 'TK2-4' | 'DF';
type TankKey = 'TK1' | 'TK2' | 'TK3' | 'TK4' | 'DF';
type PhotoSlot = 'location' | 'reaction' | 'defect';

type LeakPhoto = { slot: PhotoSlot; file: string; w: number; h: number };
type LeakMarker = { map: MapId; x: number; y: number };
type LeakItem = {
  id: string;
  no: number;
  ship: string;
  tank: TankKey;
  level: string;
  wall: string;
  welding: string;
  defect: string;
  leakValue: string;
  note: string;
  official: boolean;
  group: 'LNG' | 'DF';
  photos: LeakPhoto[];
  markers: LeakMarker[];
};
type LeakData = {
  version: number;
  maps: Record<MapId, { width: number; height: number }>;
  leaks: LeakItem[];
};

const BASE = '/leak';
const TANKS: TankKey[] = ['TK1', 'TK2', 'TK3', 'TK4', 'DF'];
const MAP_OF: Record<TankKey, MapId> = { TK1: 'TK1', TK2: 'TK2-4', TK3: 'TK2-4', TK4: 'TK2-4', DF: 'DF' };
const MAP_LABEL: Record<MapId, string> = { TK1: 'TK1', 'TK2-4': 'TK2~4', DF: 'DF' };
const SLOT_LABEL: Record<PhotoSlot, string> = { location: '위치', reaction: '반응', defect: '결함' };
const ZOOMS = [1, 1.5, 2, 3];

type KindFilter = 'ALL' | 'OFFICIAL' | 'UNOFFICIAL';

function starPath(cx: number, cy: number, r: number) {
  const pts: string[] = [];
  for (let i = 0; i < 10; i += 1) {
    const rr = i % 2 === 0 ? r : r * 0.45;
    const a = (Math.PI / 5) * i - Math.PI / 2;
    pts.push(`${(cx + rr * Math.cos(a)).toFixed(1)},${(cy + rr * Math.sin(a)).toFixed(1)}`);
  }
  return `M${pts.join('L')}Z`;
}

export default function LeakStatus() {
  const [data, setData] = useState<LeakData | null>(null);
  const [loadError, setLoadError] = useState('');
  const [ship, setShip] = useState('ALL');
  const [tank, setTank] = useState<'ALL' | TankKey>('ALL');
  const [kind, setKind] = useState<KindFilter>('ALL');
  const [mapPick, setMapPick] = useState<MapId>('TK2-4');
  const [zoom, setZoom] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [viewer, setViewer] = useState<{ leakId: string; index: number } | null>(null);
  const mapCardRef = useRef<HTMLDivElement | null>(null);
  const mapBoxRef = useRef<HTMLDivElement | null>(null);
  const [boxWidth, setBoxWidth] = useState(360);

  // 도면 칸의 실제 폭을 재서, 확대 배율과 상관없이 ★·라벨이 화면에서 같은 크기로 보이게 합니다.
  useEffect(() => {
    const el = mapBoxRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w) setBoxWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [data]);

  useEffect(() => {
    let alive = true;
    fetch(`${BASE}/leak-data.json`, { cache: 'force-cache' })
      .then((res) => {
        if (!res.ok) throw new Error(String(res.status));
        return res.json();
      })
      .then((json: LeakData) => {
        if (alive) setData(json);
      })
      .catch(() => {
        if (alive) setLoadError('Leak 데이터를 불러오지 못했습니다.');
      });
    return () => {
      alive = false;
    };
  }, []);

  const leaks = useMemo(() => data?.leaks ?? [], [data]);

  const shipOptions = useMemo(() => {
    const ships = Array.from(new Set(leaks.map((l) => l.ship))).sort();
    return [{ value: 'ALL', label: '전체 호선' }, ...ships.map((s) => ({ value: s, label: `${s}` }))];
  }, [leaks]);

  // 호선·종류 필터만 적용한 목록 (탱크 칩 건수 표시용)
  const byShipKind = useMemo(
    () =>
      leaks.filter(
        (l) =>
          (ship === 'ALL' || l.ship === ship) &&
          (kind === 'ALL' || (kind === 'OFFICIAL' ? l.official : !l.official)),
      ),
    [leaks, ship, kind],
  );

  const filtered = useMemo(
    () => byShipKind.filter((l) => tank === 'ALL' || l.tank === tank),
    [byShipKind, tank],
  );

  // 탱크를 '전체'로 두었을 때, 고른 도면에 리크가 없으면 리크가 있는 도면을 대신 보여줍니다.
  const activeMap: MapId = useMemo(() => {
    if (tank !== 'ALL') return MAP_OF[tank];
    const has = (m: MapId) => filtered.some((l) => l.markers.some((mk) => mk.map === m));
    if (has(mapPick)) return mapPick;
    return (['TK2-4', 'TK1', 'DF'] as MapId[]).find(has) ?? mapPick;
  }, [tank, mapPick, filtered]);

  const mapLeaks = useMemo(
    () => filtered.filter((l) => l.markers.some((m) => m.map === activeMap)),
    [filtered, activeMap],
  );

  const counts = useMemo(() => {
    const official = byShipKind.filter((l) => l.official).length;
    return {
      total: byShipKind.length,
      official,
      unofficial: byShipKind.length - official,
      ships: new Set(byShipKind.map((l) => l.ship)).size,
    };
  }, [byShipKind]);

  const detail = detailId ? leaks.find((l) => l.id === detailId) ?? null : null;
  const viewerLeak = viewer ? leaks.find((l) => l.id === viewer.leakId) ?? null : null;

  const showOnMap = (leak: LeakItem) => {
    setDetailId(null);
    setTank(leak.tank);
    setSelectedId(leak.id);
    window.setTimeout(() => mapCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  };

  if (loadError) {
    return (
      <div className="bg-white p-6 rounded-xl border border-[#E2E5E9] text-center text-xs text-red-600 flex items-center justify-center gap-2">
        <AlertTriangle className="h-4 w-4" />
        {loadError}
      </div>
    );
  }
  if (!data) {
    return (
      <div className="bg-white p-6 rounded-xl border border-[#E2E5E9] text-center text-xs text-[#64748B]">
        Leak 현황을 불러오는 중…
      </div>
    );
  }

  const mapInfo = data.maps[activeMap];
  const showTankPrefix = activeMap === 'TK2-4' && tank === 'ALL';
  const pxPerUnit = (boxWidth * zoom) / mapInfo.width; // 도면 1단위가 화면에서 몇 px인지
  const unit = 1 / pxPerUnit; // 화면 1px에 해당하는 도면 단위
  const markerCount = mapLeaks.reduce((n, l) => n + l.markers.filter((m) => m.map === activeMap).length, 0);
  const showAllLabels = zoom >= 2 || ship !== 'ALL' || markerCount <= 8;

  return (
    <div className="space-y-3">
      {/* 요약 + 필터 */}
      <div className="bg-white p-3.5 rounded-xl border border-[#E2E5E9] shadow-2xs space-y-3">
        <div className="grid grid-cols-4 gap-2 text-center">
          {[
            { label: '전체', value: counts.total, cls: 'text-[#243B5A]' },
            { label: '공식', value: counts.official, cls: 'text-red-600' },
            { label: '비공식', value: counts.unofficial, cls: 'text-amber-600' },
            { label: '호선', value: counts.ships, cls: 'text-[#1F2937]' },
          ].map((c) => (
            <div key={c.label} className="rounded-lg border border-[#E2E5E9] bg-slate-50 py-2">
              <div className="text-[10px] font-semibold text-[#64748B]">{c.label}</div>
              <div className={`text-base font-bold font-mono ${c.cls}`}>{c.value}</div>
            </div>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <Search className="h-4 w-4 text-[#64748B] shrink-0" />
          <AppSelect
            ariaLabel="호선 선택"
            value={ship}
            options={shipOptions}
            onChange={(v) => {
              setShip(v);
              setSelectedId(null);
            }}
            className="flex-1 min-h-[40px] rounded-lg border border-[#E2E5E9] bg-[#F8FAFC] px-3 py-2 text-xs font-bold text-[#243B5A]"
          />
          <div className="flex rounded-lg border border-[#E2E5E9] overflow-hidden shrink-0">
            {(
              [
                ['ALL', '전체'],
                ['OFFICIAL', '공식'],
                ['UNOFFICIAL', '비공식'],
              ] as [KindFilter, string][]
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => {
                  setKind(k);
                  setSelectedId(null);
                }}
                className={`px-2.5 min-h-[40px] text-[11px] font-semibold transition cursor-pointer ${
                  kind === k ? 'bg-[#243B5A] text-white' : 'bg-white text-[#64748B] hover:bg-slate-50'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex gap-1.5 overflow-x-auto pb-0.5">
          {(['ALL', ...TANKS] as ('ALL' | TankKey)[]).map((t) => {
            const n = t === 'ALL' ? byShipKind.length : byShipKind.filter((l) => l.tank === t).length;
            const active = tank === t;
            return (
              <button
                key={t}
                type="button"
                onClick={() => {
                  setTank(t);
                  setSelectedId(null);
                }}
                disabled={t !== 'ALL' && n === 0}
                className={`shrink-0 min-h-[36px] px-3 rounded-lg text-xs font-semibold border transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  active ? 'bg-[#243B5A] text-white border-[#243B5A]' : 'bg-white text-[#475569] border-[#CBD5E1] hover:bg-slate-50'
                }`}
              >
                {t === 'ALL' ? '전체 TK' : t}
                <span className={`ml-1 font-mono text-[10px] ${active ? 'text-white/80' : 'text-[#94A3B8]'}`}>{n}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 도면 */}
      <div ref={mapCardRef} className="bg-white p-3 rounded-xl border border-[#E2E5E9] shadow-2xs space-y-2 scroll-mt-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <MapPin className="h-4 w-4 text-[#243B5A] shrink-0" />
            <h3 className="text-xs font-bold text-[#1F2937] truncate">
              Leak 위치 · {tank === 'ALL' ? MAP_LABEL[activeMap] : tank}
              {ship !== 'ALL' ? ` · ${ship}` : ''}
            </h3>
            <span className="text-[10px] text-[#64748B] shrink-0">{mapLeaks.length}건</span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              aria-label="축소"
              onClick={() => setZoom((z) => ZOOMS[Math.max(0, ZOOMS.indexOf(z) - 1)])}
              className="h-9 w-9 flex items-center justify-center rounded-lg border border-[#E2E5E9] text-[#243B5A] hover:bg-slate-50 cursor-pointer"
            >
              <Minus className="h-4 w-4" />
            </button>
            <span className="w-9 text-center text-[11px] font-mono text-[#64748B]">{zoom}x</span>
            <button
              type="button"
              aria-label="확대"
              onClick={() => setZoom((z) => ZOOMS[Math.min(ZOOMS.length - 1, ZOOMS.indexOf(z) + 1)])}
              className="h-9 w-9 flex items-center justify-center rounded-lg border border-[#E2E5E9] text-[#243B5A] hover:bg-slate-50 cursor-pointer"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        </div>

        {tank === 'ALL' && (
          <div className="flex gap-1.5">
            {(['TK1', 'TK2-4', 'DF'] as MapId[]).map((m) => {
              const n = filtered.filter((l) => l.markers.some((mk) => mk.map === m)).length;
              return (
                <button
                  key={m}
                  type="button"
                  disabled={n === 0}
                  onClick={() => setMapPick(m)}
                  className={`min-h-[32px] px-3 rounded-lg text-[11px] font-semibold border transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    activeMap === m ? 'bg-[#243B5A]/10 text-[#243B5A] border-[#243B5A]' : 'bg-white text-[#64748B] border-[#E2E5E9]'
                  }`}
                >
                  {MAP_LABEL[m]} 도면 <span className="font-mono">{n}</span>
                </button>
              );
            })}
          </div>
        )}

        <div ref={mapBoxRef} className="overflow-auto rounded-lg border border-[#E2E5E9] bg-white">
          <div style={{ width: `${zoom * 100}%` }}>
            <svg
              viewBox={`0 0 ${mapInfo.width} ${mapInfo.height}`}
              className="block w-full h-auto select-none"
              onClick={() => setSelectedId(null)}
            >
              <image href={`${BASE}/maps/${activeMap}.svg`} x={0} y={0} width={mapInfo.width} height={mapInfo.height} />
              {mapLeaks.flatMap((leak) =>
                leak.markers
                  .filter((m) => m.map === activeMap)
                  .map((m, k) => {
                    const sel = selectedId === leak.id;
                    const dim = selectedId !== null && !sel;
                    const color = leak.official ? '#E11D48' : '#F59E0B';
                    const label = `${showTankPrefix ? `${leak.tank} ` : ''}S${leak.ship}${leak.official ? '' : ' 비공식'}`;
                    const r = (sel ? 11 : 7.5) * unit;
                    const fs = 10 * unit;
                    const lw = label.length * fs * 0.62 + 6 * unit;
                    const showLabel = showAllLabels || sel;
                    return (
                      <g
                        key={`${leak.id}-${k}`}
                        opacity={dim ? 0.3 : 1}
                        className="cursor-pointer"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (sel) setDetailId(leak.id);
                          else setSelectedId(leak.id);
                        }}
                      >
                        {sel && <circle cx={m.x} cy={m.y} r={17 * unit} fill="none" stroke="#2563EB" strokeWidth={2.5 * unit} />}
                        <circle cx={m.x} cy={m.y} r={16 * unit} fill="transparent" />
                        <path d={starPath(m.x, m.y, r)} fill={color} stroke="#fff" strokeWidth={1 * unit} />
                        {showLabel && (
                          <>
                            <rect
                              x={m.x + r}
                              y={m.y - r - fs * 1.3}
                              width={lw}
                              height={fs * 1.4}
                              rx={2 * unit}
                              fill="#fff"
                              fillOpacity={0.92}
                              stroke={color}
                              strokeWidth={0.8 * unit}
                              strokeDasharray={leak.official ? undefined : `${3 * unit} ${2 * unit}`}
                            />
                            <text x={m.x + r + 3 * unit} y={m.y - r - fs * 0.25} fontSize={fs} fill={color} fontWeight={700}>
                              {label}
                            </text>
                          </>
                        )}
                      </g>
                    );
                  }),
              )}
            </svg>
          </div>
        </div>
        <p className="text-[10px] text-[#64748B]">
          ★ 누르면 강조, 한 번 더 누르면 상세(사진) 보기{showAllLabels ? '' : ' · 라벨은 2x 확대 또는 호선 선택 시 표시'} · <span className="text-red-600 font-semibold">빨강</span> 공식 ·{' '}
          <span className="text-amber-600 font-semibold">주황</span> 비공식
        </p>
      </div>

      {/* 목록 */}
      <div className="bg-white p-3 rounded-xl border border-[#E2E5E9] shadow-2xs space-y-2">
        <h3 className="text-xs font-bold text-[#1F2937]">
          Leak 목록 <span className="text-[#64748B] font-normal">({filtered.length}건)</span>
        </h3>
        {filtered.length === 0 ? (
          <div className="py-6 text-center text-xs text-[#64748B]">조건에 맞는 Leak이 없습니다.</div>
        ) : (
          <div className="grid gap-2 md:grid-cols-2">
            {filtered.map((leak) => {
              const sel = selectedId === leak.id;
              return (
                <button
                  key={leak.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(leak.id);
                    setDetailId(leak.id);
                  }}
                  className={`text-left rounded-lg border px-3 py-2.5 transition cursor-pointer min-h-[44px] ${
                    sel ? 'border-[#2563EB] bg-blue-50/50' : 'border-[#E2E5E9] hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="bg-[#243B5A] text-white text-[11px] font-mono font-bold px-1.5 py-0.5 rounded">{leak.ship}</span>
                    <span className="text-[11px] font-bold text-[#243B5A] border border-[#CBD5E1] px-1.5 py-0.5 rounded">{leak.tank}</span>
                    <span
                      className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                        leak.official ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700 border border-dashed border-amber-400'
                      }`}
                    >
                      {leak.official ? '공식' : '비공식'}
                    </span>
                    <span className="ml-auto flex items-center gap-1 text-[10px] text-[#64748B]">
                      <ImageIcon className="h-3 w-3" />
                      {leak.photos.length}
                      {leak.markers.length === 0 && <span className="text-amber-600 ml-1">맵 위치 없음</span>}
                    </span>
                  </div>
                  <div className="mt-1.5 grid grid-cols-4 gap-1 text-[11px]">
                    <div>
                      <div className="text-[9px] text-[#94A3B8]">Lv.</div>
                      <div className="font-semibold text-[#1F2937]">{leak.level || '-'}</div>
                    </div>
                    <div>
                      <div className="text-[9px] text-[#94A3B8]">Wall</div>
                      <div className="font-semibold text-[#1F2937]">{leak.wall || '-'}</div>
                    </div>
                    <div>
                      <div className="text-[9px] text-[#94A3B8]">Welding</div>
                      <div className="font-semibold text-[#1F2937] truncate">{leak.welding || '-'}</div>
                    </div>
                    <div>
                      <div className="text-[9px] text-[#94A3B8]">Defect</div>
                      <div className="font-semibold text-[#1F2937] truncate">{leak.defect || '-'}</div>
                    </div>
                  </div>
                  {(leak.note || leak.leakValue) && (
                    <div className="mt-1 text-[10px] text-[#64748B]">
                      {leak.leakValue && <span className="mr-2">Leak 값 {leak.leakValue}</span>}
                      {leak.note}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* 상세 */}
      {detail && (
        <TopLayer>
          <div
            className="fixed inset-0 z-[1000] flex items-end sm:items-center justify-center bg-slate-900/40"
            onClick={() => setDetailId(null)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Leak 상세"
              onClick={(e) => e.stopPropagation()}
              className="w-full sm:max-w-lg max-h-[90vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-white p-4 space-y-3 shadow-[0_12px_32px_rgba(15,23,42,0.18)]"
            >
              <div className="flex items-center justify-between border-b border-[#E2E5E9] pb-2">
                <div className="flex items-center gap-1.5">
                  <span className="bg-[#243B5A] text-white text-xs font-mono font-bold px-2 py-0.5 rounded">{detail.ship}</span>
                  <span className="text-xs font-bold text-[#243B5A]">{detail.tank}</span>
                  <span
                    className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                      detail.official ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700'
                    }`}
                  >
                    {detail.official ? '공식' : '비공식'}
                  </span>
                </div>
                <button
                  type="button"
                  aria-label="닫기"
                  onClick={() => setDetailId(null)}
                  className="h-9 w-9 flex items-center justify-center rounded-lg text-[#64748B] hover:bg-slate-100 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2 text-xs">
                {[
                  ['Lv.', detail.level],
                  ['Wall', detail.wall],
                  ['Welding', detail.welding],
                  ['Defect', detail.defect],
                  ['Leak 값', detail.leakValue],
                  ['비고', detail.note],
                ]
                  .filter(([, v]) => v)
                  .map(([k, v]) => (
                    <div key={k} className="rounded-lg bg-slate-50 border border-[#E2E5E9] px-2 py-1.5">
                      <div className="text-[10px] text-[#64748B]">{k}</div>
                      <div className="font-semibold text-[#1F2937] break-all">{v}</div>
                    </div>
                  ))}
              </div>

              {detail.photos.length === 0 ? (
                <div className="py-4 text-center text-xs text-[#64748B] border border-dashed border-[#CBD5E1] rounded-lg">
                  등록된 사진이 없습니다.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {detail.photos.map((p, i) => (
                    <button
                      key={p.file}
                      type="button"
                      onClick={() => setViewer({ leakId: detail.id, index: i })}
                      className="text-left rounded-lg border border-[#E2E5E9] overflow-hidden cursor-pointer hover:border-[#243B5A]"
                    >
                      <div className="px-2 py-1 text-[11px] font-semibold text-[#243B5A] bg-slate-50 border-b border-[#E2E5E9]">
                        {SLOT_LABEL[p.slot]} 사진
                      </div>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={`${BASE}/photos/${p.file}`}
                        alt={`${detail.ship} ${detail.tank} ${SLOT_LABEL[p.slot]} 사진`}
                        loading="lazy"
                        width={p.w}
                        height={p.h}
                        className="block w-full h-auto"
                      />
                    </button>
                  ))}
                </div>
              )}

              {detail.markers.length > 0 ? (
                <button
                  type="button"
                  onClick={() => showOnMap(detail)}
                  className="w-full min-h-[44px] flex items-center justify-center gap-1.5 rounded-lg bg-[#243B5A] hover:bg-[#1d3049] text-white text-xs font-bold cursor-pointer"
                >
                  <MapPin className="h-4 w-4" />
                  맵에서 위치 보기
                </button>
              ) : (
                <div className="text-center text-[11px] text-amber-700">엑셀 도면에 이 Leak의 ★ 표시가 없습니다.</div>
              )}
            </div>
          </div>
        </TopLayer>
      )}

      {/* 사진 크게 보기 */}
      {viewer && viewerLeak && viewerLeak.photos[viewer.index] && (
        <TopLayer>
          <div className="fixed inset-0 z-[1001] bg-black/90 flex flex-col" onClick={() => setViewer(null)}>
            <div className="flex items-center justify-between p-3 text-white text-xs">
              <span className="font-semibold">
                {viewerLeak.ship} {viewerLeak.tank} · {SLOT_LABEL[viewerLeak.photos[viewer.index].slot]} 사진 ({viewer.index + 1}/
                {viewerLeak.photos.length})
              </span>
              <button type="button" aria-label="닫기" className="h-10 w-10 flex items-center justify-center rounded-lg hover:bg-white/10 cursor-pointer">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex-1 overflow-auto flex items-center justify-center p-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`${BASE}/photos/${viewerLeak.photos[viewer.index].file}`}
                alt=""
                className="max-w-full max-h-full object-contain"
                onClick={(e) => {
                  e.stopPropagation();
                  setViewer({ leakId: viewerLeak.id, index: (viewer.index + 1) % viewerLeak.photos.length });
                }}
              />
            </div>
            <div className="p-3 text-center text-[11px] text-white/70">사진을 누르면 다음 사진, 바깥을 누르면 닫힙니다.</div>
          </div>
        </TopLayer>
      )}
    </div>
  );
}
