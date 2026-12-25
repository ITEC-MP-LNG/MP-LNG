'use client';

// Status > Leak 현황 (관리자 전용)
// - 목록·등록·수정·삭제: /api/leaks (관리자 세션 확인 후 서버에서 DB 접근). 탭을 열 때 1번만 조회합니다.
// - 도면: public/leak/maps/*.svg (TK1 / TK2~4 공통 / DF), 엑셀에서 옮긴 사진: public/leak/photos, 새 사진: leak-photos 버킷
// - 호선 번호·구분(LNG / DF NH3 / DF He)은 호선 등록 정보(선종 및 프로젝트명)를 그대로 씁니다.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Download, Image as ImageIcon, Loader2, MapPin, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { AppSelect } from '@/components/AppSelect';
import { TopLayer } from '@/components/TopLayer';
import LeakMap, { type LeakMapMarker } from '@/components/leak/LeakMap';
import LeakForm, { type LeakShip } from '@/components/leak/LeakForm';
import {
  LEAK_MAPS,
  LEAK_SLOT_LABEL,
  SHIP_KIND_LABEL,
  leakPhotoUrl,
  mapOfTank,
  shipKindOf,
  type LeakMapId,
  type LeakRecord,
  type LeakShipKind,
  type LeakTank,
} from '@/lib/leak';

type KindFilter = 'ALL' | 'OFFICIAL' | 'UNOFFICIAL';
type GroupFilter = 'ALL' | LeakShipKind;

const GROUPS: GroupFilter[] = ['ALL', 'LNG', 'DF-NH3', 'DF-HE'];
const GROUP_LABEL: Record<GroupFilter, string> = { ALL: '전체', LNG: 'LNG (TK1~4)', 'DF-NH3': 'DF NH3', 'DF-HE': 'DF He' };

async function fetchLeaks(): Promise<LeakRecord[]> {
  const res = await fetch('/api/leaks', { credentials: 'same-origin', cache: 'no-store' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || 'Leak 데이터를 불러오지 못했습니다.');
  return body.records as LeakRecord[];
}

export default function LeakStatus({ ships }: { ships: LeakShip[] }) {
  const [records, setRecords] = useState<LeakRecord[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [group, setGroup] = useState<GroupFilter>('ALL');
  const [ship, setShip] = useState('ALL');
  const [defect, setDefect] = useState('ALL');
  const [tank, setTank] = useState<'ALL' | LeakTank>('ALL');
  const [kind, setKind] = useState<KindFilter>('ALL');
  const [query, setQuery] = useState('');
  const [mapPick, setMapPick] = useState<LeakMapId>('TK2-4');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [viewer, setViewer] = useState<{ id: string; index: number } | null>(null);
  const [form, setForm] = useState<{ record: LeakRecord | null } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [excelMsg, setExcelMsg] = useState('');
  const mapCardRef = useRef<HTMLDivElement | null>(null);

  const reload = useCallback(() => {
    setLoadError('');
    setRecords(null);
    fetchLeaks()
      .then(setRecords)
      .catch((e) => setLoadError((e as Error)?.message || 'Leak 데이터를 불러오지 못했습니다.'));
  }, []);

  useEffect(() => {
    let alive = true;
    fetchLeaks()
      .then((list) => {
        if (alive) setRecords(list);
      })
      .catch((e) => {
        if (alive) setLoadError((e as Error)?.message || 'Leak 데이터를 불러오지 못했습니다.');
      });
    return () => {
      alive = false;
    };
  }, []);

  const shipNameOf = useMemo(() => {
    const m = new Map(ships.map((s) => [s.ship_no, s.ship_name]));
    return (no: string) => m.get(no) || '';
  }, [ships]);
  const kindOf = useCallback((no: string): LeakShipKind => shipKindOf(shipNameOf(no)), [shipNameOf]);

  const all = useMemo(() => records ?? [], [records]);

  // 검색 조건 (TK 칩 제외) — TK별 건수 표시에 사용
  const base = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter(
      (r) =>
        (group === 'ALL' || kindOf(r.ship_no) === group) &&
        (ship === 'ALL' || r.ship_no === ship) &&
        (defect === 'ALL' || r.defect === defect) &&
        (kind === 'ALL' || (kind === 'OFFICIAL' ? r.official : !r.official)) &&
        (!q || [r.ship_no, r.tank, r.level, r.wall, r.welding, r.defect, r.note, r.leak_value].join(' ').toLowerCase().includes(q)),
    );
  }, [all, group, ship, defect, kind, query, kindOf]);

  const filtered = useMemo(() => base.filter((r) => tank === 'ALL' || r.tank === tank), [base, tank]);

  const shipOptions = useMemo(() => {
    const list = Array.from(new Set(all.filter((r) => group === 'ALL' || kindOf(r.ship_no) === group).map((r) => r.ship_no))).sort();
    return [{ value: 'ALL', label: '전체 호선' }, ...list.map((s) => ({ value: s, label: `${s}  ·  ${shipNameOf(s) || '-'}` }))];
  }, [all, group, kindOf, shipNameOf]);

  const defectOptions = useMemo(
    () => [
      { value: 'ALL', label: '전체 결함' },
      ...Array.from(new Set(all.map((r) => r.defect).filter(Boolean)))
        .sort()
        .map((d) => ({ value: d, label: d })),
    ],
    [all],
  );

  const defectCounts = useMemo(() => {
    const m = new Map<string, number>();
    base.forEach((r) => {
      if (r.defect) m.set(r.defect, (m.get(r.defect) || 0) + 1);
    });
    return Array.from(m.entries()).sort((a, b) => b[1] - a[1]);
  }, [base]);

  const activeMap: LeakMapId = useMemo(() => {
    if (tank !== 'ALL') return mapOfTank(tank);
    if (group === 'DF-NH3' || group === 'DF-HE') return 'DF';
    const has = (m: LeakMapId) => filtered.some((r) => r.map_x !== null && mapOfTank(r.tank) === m);
    if (has(mapPick)) return mapPick;
    return (['TK2-4', 'TK1', 'DF'] as LeakMapId[]).find(has) ?? mapPick;
  }, [tank, group, mapPick, filtered]);

  const markers: LeakMapMarker[] = useMemo(
    () =>
      filtered
        .filter((r) => r.map_x !== null && r.map_y !== null && mapOfTank(r.tank) === activeMap)
        .map((r) => ({
          key: r.id,
          x: r.map_x!,
          y: r.map_y!,
          label: `${activeMap === 'TK2-4' && tank === 'ALL' ? `${r.tank} ` : ''}S${r.ship_no}${r.official ? '' : ' 비공식'}`,
          color: r.official ? '#E11D48' : '#F59E0B',
          dashed: !r.official,
          selected: selectedId === r.id,
          dim: selectedId !== null && selectedId !== r.id,
        })),
    [filtered, activeMap, tank, selectedId],
  );

  const counts = useMemo(() => {
    const official = base.filter((r) => r.official).length;
    return { total: base.length, official, unofficial: base.length - official, ships: new Set(base.map((r) => r.ship_no)).size };
  }, [base]);

  // 표: 호선별로 묶어 정렬 (호선 → TK → 등록순)
  const tableRows = useMemo(
    () => [...filtered].sort((a, b) => a.ship_no.localeCompare(b.ship_no) || a.tank.localeCompare(b.tank) || a.created_at.localeCompare(b.created_at)),
    [filtered],
  );

  const detail = detailId ? all.find((r) => r.id === detailId) ?? null : null;
  const viewerRec = viewer ? all.find((r) => r.id === viewer.id) ?? null : null;

  const resetSelection = () => setSelectedId(null);

  const showOnMap = (r: LeakRecord) => {
    setDetailId(null);
    setTank(r.tank);
    setSelectedId(r.id);
    window.setTimeout(() => mapCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  };

  const removeRecord = async (r: LeakRecord) => {
    if (!window.confirm(`${r.ship_no} ${r.tank} ${r.wall ? `${r.wall} wall ` : ''}Leak을 삭제할까요?\n사진도 함께 삭제되며 되돌릴 수 없습니다.`)) return;
    setDeleting(true);
    try {
      const res = await fetch('/api/leaks', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ id: r.id }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || '삭제하지 못했습니다.');
      setRecords((prev) => (prev ? prev.filter((x) => x.id !== r.id) : prev));
      setDetailId(null);
      setSelectedId(null);
    } catch (e) {
      window.alert((e as Error)?.message || '삭제하지 못했습니다.');
    } finally {
      setDeleting(false);
    }
  };

  const exportExcel = async () => {
    if (excelMsg) return;
    setExcelMsg('준비 중…');
    try {
      const { downloadLeakExcel } = await import('@/components/leak/leakExcel');
      const order = [...all].sort((a, b) => a.created_at.localeCompare(b.created_at));
      await downloadLeakExcel(order, kindOf, setExcelMsg);
    } catch (e) {
      window.alert((e as Error)?.message || '엑셀을 만들지 못했습니다.');
    } finally {
      setExcelMsg('');
    }
  };

  if (loadError) {
    return (
      <div className="bg-white p-6 rounded-xl border border-[#E2E5E9] text-center text-xs text-red-600 space-y-2">
        <div className="flex items-center justify-center gap-2">
          <AlertTriangle className="h-4 w-4" />
          {loadError}
        </div>
        <button type="button" onClick={reload} className="min-h-[36px] px-3 rounded-lg border border-[#CBD5E1] text-[#475569] cursor-pointer">
          다시 불러오기
        </button>
      </div>
    );
  }
  if (!records) {
    return (
      <div className="bg-white p-6 rounded-xl border border-[#E2E5E9] text-center text-xs text-[#64748B] flex items-center justify-center gap-2">
        <Loader2 className="h-4 w-4 animate-spin" />
        Leak 현황을 불러오는 중…
      </div>
    );
  }

  const isDfGroup = group === 'DF-NH3' || group === 'DF-HE';
  const tankChips: ('ALL' | LeakTank)[] = isDfGroup ? [] : group === 'LNG' ? ['ALL', 'TK1', 'TK2', 'TK3', 'TK4'] : ['ALL', 'TK1', 'TK2', 'TK3', 'TK4', 'DF'];
  const filtersOn = group !== 'ALL' || ship !== 'ALL' || defect !== 'ALL' || kind !== 'ALL' || tank !== 'ALL' || query.trim() !== '';

  return (
    <div className="space-y-3">
      {/* 도구 */}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => setForm({ record: null })}
          className="flex-1 min-h-[44px] flex items-center justify-center gap-1.5 rounded-lg bg-[#243B5A] hover:bg-[#1d3049] text-white text-xs font-bold cursor-pointer"
        >
          <Plus className="h-4 w-4" />
          Leak 등록
        </button>
        <button
          type="button"
          onClick={exportExcel}
          disabled={!!excelMsg || all.length === 0}
          className="flex-1 min-h-[44px] flex items-center justify-center gap-1.5 rounded-lg border border-[#16A34A] text-[#15803D] bg-white hover:bg-green-50 text-xs font-bold cursor-pointer disabled:opacity-60"
        >
          {excelMsg ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
          {excelMsg || '엑셀 다운로드'}
        </button>
      </div>

      {/* 검색 */}
      <div className="bg-white p-3.5 rounded-xl border border-[#E2E5E9] shadow-2xs space-y-2.5">
        <div className="grid grid-cols-4 gap-2 text-center">
          {[
            { label: '검색 결과', value: counts.total, cls: 'text-[#243B5A]' },
            { label: '공식', value: counts.official, cls: 'text-red-600' },
            { label: '비공식', value: counts.unofficial, cls: 'text-amber-600' },
            { label: '호선', value: counts.ships, cls: 'text-[#1F2937]' },
          ].map((c) => (
            <div key={c.label} className="rounded-lg border border-[#E2E5E9] bg-slate-50 py-1.5">
              <div className="text-[10px] font-semibold text-[#64748B]">{c.label}</div>
              <div className={`text-base font-bold font-mono ${c.cls}`}>{c.value}</div>
            </div>
          ))}
        </div>

        <div className="flex gap-1.5 overflow-x-auto pb-0.5">
          {GROUPS.map((g) => (
            <button
              key={g}
              type="button"
              onClick={() => {
                setGroup(g);
                setShip('ALL');
                setTank('ALL');
                resetSelection();
              }}
              className={`shrink-0 min-h-[36px] px-3 rounded-lg text-xs font-semibold border cursor-pointer ${
                group === g ? 'bg-[#243B5A] text-white border-[#243B5A]' : 'bg-white text-[#475569] border-[#CBD5E1] hover:bg-slate-50'
              }`}
            >
              {GROUP_LABEL[g]}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <AppSelect
            ariaLabel="호선 선택"
            value={ship}
            options={shipOptions}
            onChange={(v) => {
              setShip(v);
              resetSelection();
            }}
            className="w-full min-h-[40px] rounded-lg border border-[#E2E5E9] bg-[#F8FAFC] px-3 py-2 text-xs font-bold text-[#243B5A]"
          />
          <AppSelect
            ariaLabel="결함 종류 선택"
            value={defect}
            options={defectOptions}
            onChange={(v) => {
              setDefect(v);
              resetSelection();
            }}
            className="w-full min-h-[40px] rounded-lg border border-[#E2E5E9] bg-[#F8FAFC] px-3 py-2 text-xs font-bold text-[#243B5A]"
          />
        </div>

        <div className="flex gap-2">
          <div className="flex-1 flex items-center gap-1.5 min-h-[40px] px-2.5 rounded-lg border border-[#E2E5E9] bg-white">
            <Search className="h-4 w-4 text-[#94A3B8] shrink-0" />
            <input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                resetSelection();
              }}
              placeholder="Wall, Welding, 비고 검색"
              className="flex-1 min-w-0 text-xs outline-none bg-transparent"
            />
            {query && (
              <button type="button" aria-label="검색어 지우기" onClick={() => setQuery('')} className="text-[#94A3B8] cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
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
                  resetSelection();
                }}
                className={`px-2.5 min-h-[40px] text-[11px] font-semibold cursor-pointer ${kind === k ? 'bg-[#243B5A] text-white' : 'bg-white text-[#64748B] hover:bg-slate-50'}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {tankChips.length > 0 && (
          <div className="flex gap-1.5 overflow-x-auto pb-0.5">
            {tankChips.map((t) => {
              const n = t === 'ALL' ? base.length : base.filter((r) => r.tank === t).length;
              const active = tank === t;
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => {
                    setTank(t);
                    resetSelection();
                  }}
                  disabled={t !== 'ALL' && n === 0}
                  className={`shrink-0 min-h-[34px] px-3 rounded-lg text-xs font-semibold border cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    active ? 'bg-[#243B5A] text-white border-[#243B5A]' : 'bg-white text-[#475569] border-[#CBD5E1] hover:bg-slate-50'
                  }`}
                >
                  {t === 'ALL' ? '전체 TK' : t}
                  <span className={`ml-1 font-mono text-[10px] ${active ? 'text-white/80' : 'text-[#94A3B8]'}`}>{n}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="flex flex-wrap gap-1.5 text-[10px]">
          {defectCounts.length > 0 && <span className="text-[#64748B] font-semibold self-center">결함별</span>}
          {defectCounts.map(([d, n]) => (
            <button
              key={d}
              type="button"
              onClick={() => {
                setDefect(defect === d ? 'ALL' : d);
                resetSelection();
              }}
              className={`px-2 py-1 rounded-full border cursor-pointer ${defect === d ? 'bg-[#243B5A] text-white border-[#243B5A]' : 'bg-slate-50 text-[#475569] border-[#E2E5E9]'}`}
            >
              {d} <span className="font-mono">{n}</span>
            </button>
          ))}
          {filtersOn && (
            <button
              type="button"
              onClick={() => {
                setGroup('ALL');
                setShip('ALL');
                setDefect('ALL');
                setKind('ALL');
                setTank('ALL');
                setQuery('');
                resetSelection();
              }}
              className="ml-auto px-2 py-1 rounded-full border border-[#CBD5E1] text-[#64748B] cursor-pointer"
            >
              조건 초기화
            </button>
          )}
        </div>
      </div>

      {/* 도면 (DF NH3 도면은 아직 없음) */}
      {group === 'DF-NH3' ? (
        <div className="bg-white p-4 rounded-xl border border-dashed border-[#CBD5E1] text-center text-[11px] text-[#64748B]">
          DF NH3 도면은 아직 없습니다. 목록과 사진만 표시합니다.
        </div>
      ) : (
      <div ref={mapCardRef} className="bg-white p-3 rounded-xl border border-[#E2E5E9] shadow-2xs space-y-2 scroll-mt-3">
        <LeakMap
          mapId={activeMap}
          markers={markers}
          showLabels={ship !== 'ALL' ? true : 'auto'}
          onMarkerClick={(key) => {
            if (selectedId === key) setDetailId(key);
            else setSelectedId(key);
          }}
          onBackgroundClick={resetSelection}
          toolbarLeft={
            <div className="flex items-center gap-1.5 min-w-0">
              <MapPin className="h-4 w-4 text-[#243B5A] shrink-0" />
              <h3 className="text-xs font-bold text-[#1F2937] truncate">
                {tank === 'ALL' ? `${LEAK_MAPS[activeMap].label} 도면` : tank}
                {ship !== 'ALL' ? ` · ${ship}` : ''}
              </h3>
              <span className="text-[10px] text-[#64748B] shrink-0">{markers.length}건</span>
            </div>
          }
        />
        {tank === 'ALL' && !isDfGroup && (
          <div className="flex gap-1.5">
            {(['TK1', 'TK2-4', 'DF'] as LeakMapId[])
              .filter((m) => group !== 'LNG' || m !== 'DF')
              .map((m) => {
                const n = filtered.filter((r) => r.map_x !== null && mapOfTank(r.tank) === m).length;
                return (
                  <button
                    key={m}
                    type="button"
                    disabled={n === 0}
                    onClick={() => setMapPick(m)}
                    className={`min-h-[32px] px-3 rounded-lg text-[11px] font-semibold border cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                      activeMap === m ? 'bg-[#243B5A]/10 text-[#243B5A] border-[#243B5A]' : 'bg-white text-[#64748B] border-[#E2E5E9]'
                    }`}
                  >
                    {LEAK_MAPS[m].label} <span className="font-mono">{n}</span>
                  </button>
                );
              })}
          </div>
        )}
        <p className="text-[10px] text-[#64748B]">
          ★ 누르면 강조, 한 번 더 누르면 상세 · <span className="text-red-600 font-semibold">빨강</span> 공식 · <span className="text-amber-600 font-semibold">주황</span> 비공식
        </p>
      </div>
      )}

      {/* 목록 (표) */}
      <div className="bg-white p-3 rounded-xl border border-[#E2E5E9] shadow-2xs space-y-2">
        <h3 className="text-xs font-bold text-[#1F2937]">
          Leak 목록 <span className="text-[#64748B] font-normal">({tableRows.length}건 · 호선별 정렬)</span>
        </h3>
        {tableRows.length === 0 ? (
          <div className="py-6 text-center text-xs text-[#64748B]">조건에 맞는 Leak이 없습니다.</div>
        ) : (
          <div className="overflow-x-auto -mx-1">
            <table className="w-full min-w-[520px] border-collapse text-[11px]">
              <thead>
                <tr className="bg-slate-50 text-[#475569]">
                  {['호선', 'TK', 'Lv.', 'Wall', 'Welding', 'Defect', '구분', '사진'].map((h) => (
                    <th key={h} className="border border-[#E2E5E9] px-1.5 py-2 font-semibold whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tableRows.map((r, i) => {
                  const first = i === 0 || tableRows[i - 1].ship_no !== r.ship_no;
                  let span = 1;
                  if (first) while (tableRows[i + span]?.ship_no === r.ship_no) span += 1;
                  const sel = selectedId === r.id;
                  const k = kindOf(r.ship_no);
                  return (
                    <tr
                      key={r.id}
                      onClick={() => {
                        setSelectedId(r.id);
                        setDetailId(r.id);
                      }}
                      className={`cursor-pointer text-center ${sel ? 'bg-blue-50' : 'hover:bg-slate-50'}`}
                    >
                      {first && (
                        <td rowSpan={span} className="border border-[#E2E5E9] px-1.5 py-1.5 align-middle bg-white" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() => {
                              setShip(r.ship_no);
                              resetSelection();
                            }}
                            className="font-mono font-bold text-[#243B5A] underline-offset-2 hover:underline cursor-pointer"
                            title="이 호선만 보기"
                          >
                            {r.ship_no}
                          </button>
                          {k !== 'LNG' && <div className="text-[9px] text-[#64748B]">{SHIP_KIND_LABEL[k]}</div>}
                        </td>
                      )}
                      <td className="border border-[#E2E5E9] px-1.5 py-1.5 font-semibold text-[#243B5A]">{r.tank}</td>
                      <td className="border border-[#E2E5E9] px-1.5 py-1.5">{r.level || '-'}</td>
                      <td className="border border-[#E2E5E9] px-1.5 py-1.5">{r.wall || '-'}</td>
                      <td className="border border-[#E2E5E9] px-1.5 py-1.5 whitespace-nowrap">{r.welding || '-'}</td>
                      <td className="border border-[#E2E5E9] px-1.5 py-1.5 whitespace-nowrap">
                        {r.defect || '-'}
                        {r.leak_value && <div className="text-[9px] text-[#64748B]">{r.leak_value}</div>}
                      </td>
                      <td className="border border-[#E2E5E9] px-1.5 py-1.5">
                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${r.official ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700'}`}>
                          {r.official ? '공식' : '비공식'}
                        </span>
                      </td>
                      <td className="border border-[#E2E5E9] px-1.5 py-1.5 text-[#64748B]">
                        <span className="inline-flex items-center gap-0.5">
                          <ImageIcon className="h-3 w-3" />
                          {r.photos.length}
                        </span>
                        {r.map_x === null && <div className="text-[9px] text-amber-600">위치없음</div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 상세 */}
      {detail && (
        <TopLayer>
          <div className="fixed inset-0 z-[1000] flex items-end sm:items-center justify-center bg-slate-900/40" onClick={() => setDetailId(null)}>
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Leak 상세"
              onClick={(e) => e.stopPropagation()}
              className="w-full sm:max-w-lg max-h-[90vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-white p-4 space-y-3 shadow-[0_12px_32px_rgba(15,23,42,0.18)]"
            >
              <div className="flex items-center justify-between border-b border-[#E2E5E9] pb-2">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="bg-[#243B5A] text-white text-xs font-mono font-bold px-2 py-0.5 rounded">{detail.ship_no}</span>
                  <span className="text-xs font-bold text-[#243B5A]">{detail.tank}</span>
                  <span className="text-[10px] text-[#64748B]">{shipNameOf(detail.ship_no)}</span>
                  <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${detail.official ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700'}`}>
                    {detail.official ? '공식' : '비공식'}
                  </span>
                </div>
                <button type="button" aria-label="닫기" onClick={() => setDetailId(null)} className="h-9 w-9 flex items-center justify-center rounded-lg text-[#64748B] hover:bg-slate-100 cursor-pointer">
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2 text-xs">
                {[
                  ['Lv.', detail.level],
                  ['Wall', detail.wall],
                  ['Welding', detail.welding],
                  ['Defect', detail.defect],
                  ['Leak 값', detail.leak_value],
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
                <div className="py-4 text-center text-xs text-[#64748B] border border-dashed border-[#CBD5E1] rounded-lg">등록된 사진이 없습니다.</div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {detail.photos.map((p, i) => (
                    <button
                      key={p.path}
                      type="button"
                      onClick={() => setViewer({ id: detail.id, index: i })}
                      className="text-left rounded-lg border border-[#E2E5E9] overflow-hidden cursor-pointer hover:border-[#243B5A]"
                    >
                      <div className="px-2 py-1 text-[11px] font-semibold text-[#243B5A] bg-slate-50 border-b border-[#E2E5E9]">{LEAK_SLOT_LABEL[p.slot]} 사진</div>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={leakPhotoUrl(p.path)}
                        alt={`${detail.ship_no} ${detail.tank} ${LEAK_SLOT_LABEL[p.slot]} 사진`}
                        loading="lazy"
                        width={p.w}
                        height={p.h}
                        className="block w-full h-auto"
                      />
                    </button>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  disabled={detail.map_x === null}
                  onClick={() => showOnMap(detail)}
                  className="min-h-[44px] flex items-center justify-center gap-1 rounded-lg bg-[#243B5A] hover:bg-[#1d3049] text-white text-xs font-bold cursor-pointer disabled:opacity-40"
                >
                  <MapPin className="h-4 w-4" />
                  맵 위치
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setForm({ record: detail });
                    setDetailId(null);
                  }}
                  className="min-h-[44px] flex items-center justify-center gap-1 rounded-lg border border-[#243B5A] text-[#243B5A] text-xs font-bold cursor-pointer"
                >
                  <Pencil className="h-4 w-4" />
                  수정
                </button>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => removeRecord(detail)}
                  className="min-h-[44px] flex items-center justify-center gap-1 rounded-lg border border-red-300 text-red-600 text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                  삭제
                </button>
              </div>
              {(detail.created_by || detail.updated_by) && (
                <div className="text-[10px] text-[#94A3B8] text-right">
                  {detail.updated_by ? `최종 수정 ${detail.updated_by}` : `등록 ${detail.created_by}`} · {detail.updated_at.slice(0, 10)}
                </div>
              )}
            </div>
          </div>
        </TopLayer>
      )}

      {/* 사진 크게 보기 */}
      {viewer && viewerRec && viewerRec.photos[viewer.index] && (
        <TopLayer>
          <div className="fixed inset-0 z-[1001] bg-black/90 flex flex-col" onClick={() => setViewer(null)}>
            <div className="flex items-center justify-between p-3 text-white text-xs">
              <span className="font-semibold">
                {viewerRec.ship_no} {viewerRec.tank} · {LEAK_SLOT_LABEL[viewerRec.photos[viewer.index].slot]} 사진 ({viewer.index + 1}/{viewerRec.photos.length})
              </span>
              <button type="button" aria-label="닫기" className="h-10 w-10 flex items-center justify-center rounded-lg hover:bg-white/10 cursor-pointer">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex-1 overflow-auto flex items-center justify-center p-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={leakPhotoUrl(viewerRec.photos[viewer.index].path)}
                alt=""
                className="max-w-full max-h-full object-contain"
                onClick={(e) => {
                  e.stopPropagation();
                  setViewer({ id: viewerRec.id, index: (viewer.index + 1) % viewerRec.photos.length });
                }}
              />
            </div>
            <div className="p-3 text-center text-[11px] text-white/70">사진을 누르면 다음 사진, 바깥을 누르면 닫힙니다.</div>
          </div>
        </TopLayer>
      )}

      {/* 등록·수정 */}
      {form && (
        <LeakForm
          ships={ships}
          record={form.record}
          others={all}
          onClose={() => setForm(null)}
          onSaved={(rec) => {
            setRecords((prev) => {
              const list = prev ? [...prev] : [];
              const idx = list.findIndex((x) => x.id === rec.id);
              if (idx >= 0) list[idx] = rec;
              else list.push(rec);
              return list;
            });
            setForm(null);
            setSelectedId(rec.id);
          }}
        />
      )}
    </div>
  );
}
