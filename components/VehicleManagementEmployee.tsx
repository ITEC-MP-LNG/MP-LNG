'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CarFront, ChevronDown, History, Loader2, Map as MapIcon, MapPin, ParkingSquare, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { useAppDialog } from '@/components/AppDialog';
import { supabase } from '@/lib/supabase';
import VehicleParkingMap, { MapPin as Pin, MapPoint } from '@/components/VehicleParkingMap';

type VehicleRow = { id: string; vehicle_number: string };

type UsageRow = {
  id: string;
  vehicle_id: string;
  vehicle_number: string;
  user_id: string | null;
  user_name: string;
  used_at: string;
  destination: string | null;
  purpose: string | null;
  is_parked: boolean;
  parking_remarks: string | null;
  parking_map_x: number | null;
  parking_map_y: number | null;
};

type Props = {
  currentUser: { id: string; name: string; role?: string } | null;
  /** 관리자: 차량 등록·수정·삭제, 사용이력 삭제, 타인 차량 대리 주차 가능 */
  isAdmin?: boolean;
};

const SELECT_USAGE = 'id, vehicle_id, vehicle_number, user_id, user_name, used_at, destination, purpose, is_parked, parking_remarks, parking_map_x, parking_map_y';

// 최근 N건만 조회합니다 (이력이 쌓여도 호출량이 늘지 않도록).
const USAGE_LIMIT = 150;

// 차량별 사용이력은 최근 N건만 보관하고, 넘으면 오래된 것부터 자동 삭제합니다.
const HISTORY_KEEP = 10;

// 자주 쓰는 항목 칩. 현장에 맞게 자유롭게 수정하세요. (개수 제한 없음 — 사용장소 15개, 사용목적 10개 정도도 그대로 표시됩니다)
// 최근에 내가 입력한 항목(최대 4개)이 맨 앞에 먼저 나오고, 그 뒤에 아래 목록이 이어집니다.
const DEFAULT_DESTINATIONS = ['야드', '사무실', '외부 업체', '항만'];
const DEFAULT_PURPOSES = ['현장 점검', '자재 운반', '인원 이동', '업무 출장'];

// 주차 구역 바로가기(선택). 예: { name: 'A동 앞', x: 0.32, y: 0.41 }  — 비워두면 칩이 표시되지 않습니다.
const PARKING_ZONES: Array<{ name: string; x: number; y: number }> = [];

const todayKey = () => new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD

export default function VehicleManagementEmployee({ currentUser, isAdmin = false }: Props) {
  const appDialog = useAppDialog();
  const [vehicles, setVehicles] = useState<VehicleRow[]>([]);
  const [usageRows, setUsageRows] = useState<UsageRow[]>([]);
  const [eligible, setEligible] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error' | 'warning'; message: string } | null>(null);

  const [safetyOk, setSafetyOk] = useState(false);
  const [showMap, setShowMap] = useState(false);
  const [showHistory, setShowHistory] = useState(true);
  const [vehicleForm, setVehicleForm] = useState<{ id: string | null; number: string } | null>(null);
  const [startFor, setStartFor] = useState<VehicleRow | null>(null);
  const [parkFor, setParkFor] = useState<UsageRow | null>(null);

  const currentId = String(currentUser?.id || '');
  const currentName = String(currentUser?.name || '').trim();

  const notify = useCallback((message: string, type: 'success' | 'error' | 'warning' = 'success') => setNotice({ message, type }), []);

  // 안전 안내 확인은 하루 한 번만 (기기에 저장)
  useEffect(() => {
    try { if (localStorage.getItem('vehicleSafetyOk') === todayKey()) setSafetyOk(true); } catch { /* ignore */ }
  }, []);
  const confirmSafety = (checked: boolean) => {
    setSafetyOk(checked);
    try { if (checked) localStorage.setItem('vehicleSafetyOk', todayKey()); else localStorage.removeItem('vehicleSafetyOk'); } catch { /* ignore */ }
  };

  const loadEligibility = useCallback(async () => {
    if (!currentId && !currentName) return;
    try {
      // 전체 직원 목록 대신 "내 정보 1건"만 조회해서 자격을 확인합니다.
      let me: any = null;
      if (currentId) {
        const byId = await supabase.from('app_users').select('id, name, yard_cert_details, is_suspended').eq('id', currentId).maybeSingle();
        me = byId.data || null;
      }
      if (!me && currentName) {
        const byName = await supabase.from('app_users').select('id, name, yard_cert_details, is_suspended').eq('name', currentName).limit(1);
        me = (byName.data || [])[0] || null;
      }
      const certs: Array<{ name?: string }> = Array.isArray(me?.yard_cert_details) ? me.yard_cert_details : [];
      setEligible(isAdmin || Boolean(me && !me.is_suspended && certs.some((c) => String(c?.name || '').replace(/\s/g, '').includes('작업용차량운전자교육'))));
    } catch (error: any) {
      notify(`차량 정보를 불러오지 못했습니다. ${error?.message || ''}`, 'error');
    }
  }, [currentId, currentName, isAdmin, notify]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [vehicleResult, usageResult] = await Promise.all([
        supabase.from('work_vehicles').select('id, vehicle_number').order('vehicle_number', { ascending: true }),
        supabase.from('work_vehicle_usage').select(SELECT_USAGE).order('used_at', { ascending: false }).limit(USAGE_LIMIT),
      ]);
      if (vehicleResult.error) throw vehicleResult.error;
      if (usageResult.error) throw usageResult.error;
      setVehicles((vehicleResult.data || []) as VehicleRow[]);
      setUsageRows((usageResult.data || []) as UsageRow[]);

    } catch (error: any) {
      notify(`차량 정보를 불러오지 못했습니다. ${error?.message || ''}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { void loadEligibility(); }, [loadEligibility]);

  // 차량별 최신 사용 기록 + 마지막으로 알려진 주차 좌표
  const byVehicle = useMemo(() => {
    const map = new Map<string, { latest: UsageRow; lastPos: MapPoint | null; lastPosRow: UsageRow | null }>();
    usageRows.forEach((row) => { // usageRows 는 최신순
      const entry = map.get(row.vehicle_id);
      const hasPos = row.parking_map_x != null && row.parking_map_y != null;
      if (!entry) map.set(row.vehicle_id, { latest: row, lastPos: hasPos ? { x: row.parking_map_x!, y: row.parking_map_y! } : null, lastPosRow: hasPos ? row : null });
      else if (!entry.lastPos && hasPos) { entry.lastPos = { x: row.parking_map_x!, y: row.parking_map_y! }; entry.lastPosRow = row; }
    });
    return map;
  }, [usageRows]);

  const isMine = (row: UsageRow) => (row.user_id && row.user_id === currentId) || row.user_name.trim() === currentName;

  // 최근 내가 입력한 장소/목적 (칩으로 재사용)
  const recent = useMemo(() => {
    const dest: string[] = [];
    const purp: string[] = [];
    usageRows.filter(isMine).forEach((row) => {
      if (row.destination && !dest.includes(row.destination) && dest.length < 4) dest.push(row.destination);
      if (row.purpose && !purp.includes(row.purpose) && purp.length < 4) purp.push(row.purpose);
    });
    return { dest, purp };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usageRows, currentId, currentName]);

  const allPins: Pin[] = useMemo(() => {
    const pins: Pin[] = [];
    vehicles.forEach((vehicle) => {
      const entry = byVehicle.get(vehicle.id);
      if (!entry?.lastPos) return;
      pins.push({ id: vehicle.id, x: entry.lastPos.x, y: entry.lastPos.y, vehicleNumber: vehicle.vehicle_number, muted: !entry.latest.is_parked });
    });
    return pins;
  }, [vehicles, byVehicle]);

  // ── 사용이력 자동 정리: 차량별 최근 HISTORY_KEEP건만 남김 (진행 중 기록은 건드리지 않음) ──
  const trimHistory = async (vehicleId: string) => {
    try {
      const { data, error } = await supabase.from('work_vehicle_usage').select('id, is_parked').eq('vehicle_id', vehicleId).order('used_at', { ascending: false }).limit(HISTORY_KEEP + 200);
      if (error) throw error;
      const stale = ((data || []) as Array<{ id: string; is_parked: boolean }>).slice(HISTORY_KEEP).filter((row) => row.is_parked).map((row) => row.id);
      if (stale.length === 0) return;
      const { error: deleteError } = await supabase.from('work_vehicle_usage').delete().in('id', stale);
      if (deleteError) throw deleteError;
      setUsageRows((prev) => prev.filter((row) => !stale.includes(row.id)));
    } catch (error) {
      console.error('[차량 이력 자동 정리 실패]', error);
    }
  };

  // ── 관리자: 차량 등록/수정/삭제 ──
  const saveVehicle = async () => {
    if (!isAdmin || !vehicleForm) return;
    const number = vehicleForm.number.trim().toUpperCase();
    if (!number) return appDialog.alert('입력 확인', '차량번호를 입력해주세요.');
    if (vehicles.some((v) => v.id !== vehicleForm.id && v.vehicle_number === number)) return appDialog.alert('중복 확인', '이미 등록된 차량번호입니다.');
    setBusy(true);
    try {
      if (vehicleForm.id) {
        const { error } = await supabase.from('work_vehicles').update({ vehicle_number: number, updated_at: new Date().toISOString() }).eq('id', vehicleForm.id);
        if (error) throw error;
        // 이력에 저장된 차량번호도 같이 맞춰 줍니다.
        const { error: usageError } = await supabase.from('work_vehicle_usage').update({ vehicle_number: number }).eq('vehicle_id', vehicleForm.id);
        if (usageError) throw usageError;
        setVehicles((prev) => prev.map((v) => (v.id === vehicleForm.id ? { ...v, vehicle_number: number } : v)).sort((a, b) => a.vehicle_number.localeCompare(b.vehicle_number, 'ko')));
        setUsageRows((prev) => prev.map((row) => (row.vehicle_id === vehicleForm.id ? { ...row, vehicle_number: number } : row)));
        notify('차량번호를 수정했습니다.');
      } else {
        const { data, error } = await supabase.from('work_vehicles').insert({ vehicle_number: number }).select('id, vehicle_number').maybeSingle();
        if (error) throw error;
        if (data) setVehicles((prev) => [...prev, data as VehicleRow].sort((a, b) => a.vehicle_number.localeCompare(b.vehicle_number, 'ko')));
        notify('차량을 등록했습니다.');
      }
      setVehicleForm(null);
    } catch (error: any) {
      appDialog.alert('차량 저장 오류', `차량 저장에 실패했습니다.\n${error?.message || ''}`);
    } finally {
      setBusy(false);
    }
  };

  const deleteVehicle = (vehicle: VehicleRow) => {
    if (!isAdmin) return;
    const latest = byVehicle.get(vehicle.id)?.latest;
    if (latest && !latest.is_parked) return appDialog.alert('삭제 불가', '운행 중인 차량은 삭제할 수 없습니다. 먼저 주차 처리해주세요.');
    appDialog.confirm('차량 삭제', `${vehicle.vehicle_number} 차량을 삭제하시겠습니까?\n이 차량의 사용이력도 함께 삭제되며 되돌릴 수 없습니다.`, async () => {
      try {
        const { error: usageError } = await supabase.from('work_vehicle_usage').delete().eq('vehicle_id', vehicle.id);
        if (usageError) throw usageError;
        const { error } = await supabase.from('work_vehicles').delete().eq('id', vehicle.id);
        if (error) throw error;
        setVehicles((prev) => prev.filter((v) => v.id !== vehicle.id));
        setUsageRows((prev) => prev.filter((row) => row.vehicle_id !== vehicle.id));
        notify('차량을 삭제했습니다.');
      } catch (error: any) {
        appDialog.alert('삭제 오류', `차량 삭제에 실패했습니다.\n${error?.message || ''}`);
      }
    }, { confirmLabel: '삭제' });
  };

  // ── 관리자: 사용이력 삭제 (운행 중 기록은 삭제 불가) ──
  const deleteHistoryRow = (row: UsageRow) => {
    if (!isAdmin || !row.is_parked) return;
    appDialog.confirm('사용이력 삭제', `${row.vehicle_number} · ${row.user_name}\n${new Date(row.used_at).toLocaleString('ko-KR')} 이력을 삭제하시겠습니까?`, async () => {
      const { error } = await supabase.from('work_vehicle_usage').delete().eq('id', row.id);
      if (error) return appDialog.alert('이력 삭제 오류', error.message);
      setUsageRows((prev) => prev.filter((item) => item.id !== row.id));
      notify('사용이력을 삭제했습니다.');
    }, { confirmLabel: '삭제' });
  };

  const deleteAllHistory = () => {
    if (!isAdmin) return;
    const ids = usageRows.filter((row) => row.is_parked).map((row) => row.id);
    if (ids.length === 0) return appDialog.alert('삭제할 이력 없음', '삭제할 사용이력이 없습니다.');
    appDialog.confirm('사용이력 전체 삭제', `완료된 사용이력 ${ids.length}건을 모두 삭제하시겠습니까?\n(운행 중 기록은 유지됩니다. 저장된 마지막 주차 위치도 함께 사라집니다.)\n이 작업은 되돌릴 수 없습니다.`, async () => {
      const { error } = await supabase.from('work_vehicle_usage').delete().in('id', ids);
      if (error) return appDialog.alert('전체 삭제 오류', error.message);
      setUsageRows((prev) => prev.filter((row) => !ids.includes(row.id)));
      notify('사용이력을 모두 삭제했습니다.');
    }, { confirmLabel: '전체 삭제' });
  };

  // ── 사용 시작 ──
  const startUsage = async (vehicle: VehicleRow, destination: string, purpose: string) => {
    if (!currentId || !currentName) return notify('로그인 사용자 정보를 확인할 수 없습니다.', 'error');
    setBusy(true);
    try {
      // 동시에 다른 사람이 시작했는지 최종 확인 (1건 조회)
      const check = await supabase.from('work_vehicle_usage').select('id, is_parked, user_name').eq('vehicle_id', vehicle.id).order('used_at', { ascending: false }).limit(1);
      const top = (check.data || [])[0] as { is_parked: boolean; user_name: string } | undefined;
      if (top && !top.is_parked) {
        notify(`이미 운행 중인 차량입니다. 현재 운전자: ${top.user_name}`, 'warning');
        setStartFor(null);
        await load();
        return;
      }
      const { data, error } = await supabase.from('work_vehicle_usage').insert({
        vehicle_id: vehicle.id,
        vehicle_number: vehicle.vehicle_number,
        user_id: currentId,
        user_name: currentName,
        used_at: new Date().toISOString(),
        mileage: null,
        destination: destination.trim(),
        purpose: purpose.trim(),
        maintenance_start_date: null,
        maintenance_end_date: null,
        is_business_trip: false,
        is_parked: false,
        parking_remarks: null,
      }).select(SELECT_USAGE).maybeSingle();
      if (error) throw error;
      if (data) setUsageRows((prev) => [data as UsageRow, ...prev]);
      setStartFor(null);
      void trimHistory(vehicle.id);
      notify(`${vehicle.vehicle_number} 사용을 시작했습니다.`);
    } catch (error: any) {
      notify(`사용 시작에 실패했습니다. ${error?.message || ''}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  // ── 주차 (위치 + 메모 한 번에 저장) ──
  const parkVehicle = async (row: UsageRow, point: MapPoint, remarks: string) => {
    setBusy(true);
    try {
      const { data, error } = await supabase.from('work_vehicle_usage').update({
        is_parked: true,
        parking_map_x: point.x,
        parking_map_y: point.y,
        parking_remarks: remarks.trim() || null,
        parking_updated_by_id: currentId || null,
        parking_updated_by_name: currentName || null,
        updated_at: new Date().toISOString(),
      }).eq('id', row.id).eq('is_parked', false).select(SELECT_USAGE).maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('이미 주차 처리되었거나 변경된 차량입니다. 새로고침해주세요.');
      setUsageRows((prev) => prev.map((item) => (item.id === row.id ? (data as UsageRow) : item)));
      setParkFor(null);
      notify(`${row.vehicle_number} 주차 위치를 저장했습니다.`);
    } catch (error: any) {
      notify(`주차 저장에 실패했습니다. ${error?.message || ''}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const noticeClass = notice?.type === 'error' ? 'border-red-200 bg-red-50 text-red-700' : notice?.type === 'warning' ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-emerald-200 bg-emerald-50 text-emerald-700';

  return (
    <div className="w-full space-y-1.5 bg-[#F5F6F8] px-1 pb-24 pt-1.5 text-[#1F2937] sm:px-2 sm:pt-2">
      <div className="flex items-center justify-between gap-2 px-1">
        <h2 className="flex items-center gap-2 text-base font-bold text-[#243B5A]"><CarFront className="h-5 w-5" /> 차량</h2>
        <div className="flex gap-1.5">
          {isAdmin && (
            <button type="button" onClick={() => setVehicleForm({ id: null, number: '' })} className="flex h-9 items-center gap-1 rounded-lg border border-[#E2E5E9] bg-white px-3 text-xs font-bold text-[#243B5A]">
              <Plus className="h-4 w-4" /> 차량
            </button>
          )}
          <button type="button" onClick={() => setShowMap((v) => !v)} className={`flex h-9 items-center gap-1 rounded-lg border px-3 text-xs font-bold ${showMap ? 'border-[#243B5A] bg-[#243B5A] text-white' : 'border-[#E2E5E9] bg-white text-[#243B5A]'}`}>
            <MapIcon className="h-4 w-4" /> 지도
          </button>
          <button type="button" onClick={() => void load()} disabled={loading} className="flex h-9 items-center gap-1 rounded-lg border border-[#E2E5E9] bg-white px-3 text-xs font-bold text-[#475569] disabled:opacity-50">
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {notice && (
        <div role="status" className={`flex items-start justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${noticeClass}`}>
          <span>{notice.message}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="닫기"><X className="h-3.5 w-3.5" /></button>
        </div>
      )}

      {showMap && (
        <section className="space-y-1.5 rounded-xl border border-[#E2E5E9] bg-white p-2">
          <VehicleParkingMap pins={allPins} />
          <p className="px-1 text-[11px] text-[#64748B]">흐린 배지는 운행 중인 차량의 마지막 주차 위치입니다.</p>
        </section>
      )}

      {!eligible && !loading && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">작업용차량운전자교육 자격이 확인된 직원만 차량을 사용할 수 있습니다. (조회는 가능)</div>
      )}

      <section className="space-y-1.5">
        {loading && vehicles.length === 0 ? (
          <div className="rounded-xl border border-[#E2E5E9] bg-white py-6 text-center text-xs text-[#64748B]">차량 정보를 불러오는 중입니다.</div>
        ) : vehicles.length === 0 ? (
          <div className="rounded-xl border border-[#E2E5E9] bg-white py-6 text-center text-xs text-[#64748B]">등록된 차량이 없습니다. 관리자에게 문의해주세요.</div>
        ) : vehicles.map((vehicle) => {
          const entry = byVehicle.get(vehicle.id);
          const latest = entry?.latest;
          const inUse = Boolean(latest && !latest.is_parked);
          const mine = Boolean(latest && inUse && (isAdmin || isMine(latest)));
          return (
            <article key={vehicle.id} className="overflow-hidden rounded-xl border border-[#E2E5E9] bg-white shadow-sm">
              <div className="flex items-start justify-between gap-2 p-2.5">
                <div className="min-w-0">
                  <h3 className="truncate text-base font-bold">{vehicle.vehicle_number}</h3>
                  {inUse ? (
                    <p className="mt-1 text-xs text-[#475569]">
                      <span className="font-semibold">{latest!.user_name}</span> · {latest!.destination || '-'}
                      <span className="text-[#94A3B8]"> · {new Date(latest!.used_at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}~</span>
                    </p>
                  ) : (
                    <p className="mt-1 flex items-center gap-1 text-xs text-[#64748B]">
                      <MapPin className="h-3 w-3 shrink-0" />
                      {latest?.parking_remarks || (entry?.lastPos ? '지도에 위치가 표시되어 있습니다' : '주차 위치 기록 없음')}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <span className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${inUse ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'}`}>{inUse ? '운행중' : '주차중'}</span>
                  {isAdmin && (
                    <>
                      <button type="button" aria-label="차량 수정" onClick={() => setVehicleForm({ id: vehicle.id, number: vehicle.vehicle_number })} className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E2E5E9] text-[#475569] hover:bg-[#F5F6F8]"><Pencil className="h-3.5 w-3.5" /></button>
                      <button type="button" aria-label="차량 삭제" onClick={() => deleteVehicle(vehicle)} className="flex h-8 w-8 items-center justify-center rounded-lg border border-red-200 text-red-600 hover:bg-red-50"><Trash2 className="h-3.5 w-3.5" /></button>
                    </>
                  )}
                </div>
              </div>

              {inUse ? (
                mine ? (
                  <button type="button" onClick={() => setParkFor(latest!)} className="flex h-11 w-full items-center justify-center gap-2 bg-[#243B5A] text-sm font-bold text-white active:bg-[#1B2E47]">
                    <ParkingSquare className="h-5 w-5" /> {latest && !isMine(latest) ? '대리 주차하기' : '주차하기'}
                  </button>
                ) : (
                  <div className="border-t border-[#E2E5E9] px-3 py-2 text-[11px] text-[#64748B]">운전자(또는 관리자)만 주차 처리할 수 있습니다.</div>
                )
              ) : (
                <button type="button" disabled={!eligible} onClick={() => setStartFor(vehicle)} className="flex h-11 w-full items-center justify-center gap-2 bg-[#243B5A] text-sm font-bold text-white active:bg-[#1B2E47] disabled:bg-slate-300">
                  <CarFront className="h-5 w-5" /> 사용 시작
                </button>
              )}
            </article>
          );
        })}
      </section>

      <section className="overflow-hidden rounded-xl border border-[#E2E5E9] bg-white">
        <button type="button" onClick={() => setShowHistory((v) => !v)} className="flex w-full items-center justify-between px-3 py-2.5 text-xs font-bold text-[#243B5A]">
          <span className="flex items-center gap-1.5"><History className="h-4 w-4" /> 사용이력 <span className="font-normal text-[#94A3B8]">(차량별 최근 {HISTORY_KEEP}건)</span></span>
          <ChevronDown className={`h-4 w-4 transition-transform ${showHistory ? 'rotate-180' : ''}`} />
        </button>
        {showHistory && (
          <div className="max-h-80 divide-y divide-slate-100 overflow-y-auto border-t border-[#E2E5E9]">
            {isAdmin && usageRows.some((row) => row.is_parked) && (
              <div className="flex justify-end bg-[#F8FAFC] px-3 py-2">
                <button type="button" onClick={deleteAllHistory} className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-[11px] font-bold text-red-600">전체 삭제</button>
              </div>
            )}
            {usageRows.slice(0, 60).map((row) => (
              <div key={row.id} className="flex items-center justify-between gap-2 px-3 py-2.5 text-xs">
                <div className="min-w-0">
                  <div className="truncate font-bold text-slate-800">{row.vehicle_number} · {row.user_name}</div>
                  <div className="mt-0.5 truncate text-slate-500">{new Date(row.used_at).toLocaleString('ko-KR')} · {row.destination || '-'}{row.purpose ? ` · ${row.purpose}` : ''}</div>
                  {row.parking_remarks && <div className="mt-0.5 truncate text-slate-400">주차: {row.parking_remarks}</div>}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span className={`rounded-full px-2 py-0.5 font-semibold ${row.is_parked ? 'bg-slate-100 text-slate-600' : 'bg-amber-100 text-amber-800'}`}>{row.is_parked ? '완료' : '운행중'}</span>
                  {isAdmin && row.is_parked && (
                    <button type="button" aria-label="이력 삭제" onClick={() => deleteHistoryRow(row)} className="flex h-8 w-8 items-center justify-center rounded-lg border border-red-200 text-red-600 hover:bg-red-50"><Trash2 className="h-3.5 w-3.5" /></button>
                  )}
                </div>
              </div>
            ))}
            {usageRows.length === 0 && <p className="p-4 text-center text-xs text-slate-500">사용내역이 없습니다.</p>}
          </div>
        )}
      </section>

      {appDialog.dialog}

      {vehicleForm && (
        <Sheet
          title={vehicleForm.id ? '차량 수정' : '차량 등록'}
          onClose={() => setVehicleForm(null)}
          footer={
            <button type="button" disabled={busy || !vehicleForm.number.trim()} onClick={() => void saveVehicle()} className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#243B5A] text-sm font-bold text-white disabled:opacity-40">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null} {vehicleForm.id ? '수정 저장' : '등록'}
            </button>
          }
        >
          <div className="space-y-2">
            <p className="text-xs font-bold text-[#475569]">차량번호 / 차량명</p>
            <input autoFocus value={vehicleForm.number} onChange={(event) => setVehicleForm({ ...vehicleForm, number: event.target.value })} placeholder="예: 스타리아 1 (12가 3456)" className="w-full rounded-lg border border-[#E2E5E9] px-3 py-2.5 text-sm outline-none focus:border-[#243B5A]" />
            <p className="text-[11px] text-[#94A3B8]">'스타리아 1', '스타리아 2', '포터' 등이 들어가면 지도 배지가 차종별 색상으로 표시됩니다.</p>
          </div>
        </Sheet>
      )}

      {startFor && (
        <StartSheet
          vehicle={startFor}
          busy={busy}
          safetyOk={safetyOk}
          onSafety={confirmSafety}
          destChips={[...recent.dest, ...DEFAULT_DESTINATIONS.filter((d) => !recent.dest.includes(d))]}
          purposeChips={[...recent.purp, ...DEFAULT_PURPOSES.filter((p) => !recent.purp.includes(p))]}
          onClose={() => setStartFor(null)}
          onSubmit={(destination, purpose) => void startUsage(startFor, destination, purpose)}
        />
      )}

      {parkFor && (
        <ParkSheet
          row={parkFor}
          busy={busy}
          initial={byVehicle.get(parkFor.vehicle_id)?.lastPos || null}
          others={allPins.filter((pin) => pin.id !== parkFor.vehicle_id && !pin.muted)}
          onClose={() => setParkFor(null)}
          onSubmit={(point, remarks) => void parkVehicle(parkFor, point, remarks)}
        />
      )}
    </div>
  );
}

/* ───────── 공통 바텀시트 ───────── */
function Sheet({ title, onClose, children, footer }: { title: string; onClose: () => void; children: React.ReactNode; footer: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-[70] flex items-end bg-black/50 md:items-center md:justify-center" onClick={onClose}>
      <div className="flex max-h-[92vh] w-full flex-col rounded-t-2xl bg-white md:max-w-lg md:rounded-2xl" onClick={(event) => event.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-[#E2E5E9] px-4 py-3">
          <h3 className="text-sm font-bold text-[#243B5A]">{title}</h3>
          <button type="button" onClick={onClose} aria-label="닫기" className="rounded-full p-1 text-slate-500 hover:bg-slate-100"><X className="h-5 w-5" /></button>
        </div>
        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">{children}</div>
        <div className="border-t border-[#E2E5E9] p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">{footer}</div>
      </div>
    </div>
  );
}

function Chips({ items, value, onPick }: { items: string[]; value: string; onPick: (v: string) => void }) {
  return (
    <div className="flex max-h-44 flex-wrap gap-1.5 overflow-y-auto">
      {items.map((item) => (
        <button key={item} type="button" onClick={() => onPick(item)} className={`rounded-full border px-3 py-1.5 text-xs font-semibold ${value === item ? 'border-[#243B5A] bg-[#243B5A] text-white' : 'border-[#E2E5E9] bg-white text-[#475569]'}`}>{item}</button>
      ))}
    </div>
  );
}

/* ───────── 사용 시작 ───────── */
function StartSheet({ vehicle, busy, safetyOk, onSafety, destChips, purposeChips, onClose, onSubmit }: {
  vehicle: VehicleRow; busy: boolean; safetyOk: boolean; onSafety: (checked: boolean) => void;
  destChips: string[]; purposeChips: string[]; onClose: () => void; onSubmit: (destination: string, purpose: string) => void;
}) {
  const [destination, setDestination] = useState('');
  const [purpose, setPurpose] = useState('');
  const [showGuide, setShowGuide] = useState(false);
  const ready = safetyOk && destination.trim() && purpose.trim();

  return (
    <Sheet
      title={`${vehicle.vehicle_number} 사용 시작`}
      onClose={onClose}
      footer={
        <button type="button" disabled={!ready || busy} onClick={() => onSubmit(destination, purpose)} className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#243B5A] text-sm font-bold text-white disabled:opacity-40">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CarFront className="h-4 w-4" />} 사용 시작
        </button>
      }
    >
      <div className="space-y-2">
        <p className="text-xs font-bold text-[#475569]">사용장소</p>
        <Chips items={destChips} value={destination} onPick={setDestination} />
        <input value={destination} onChange={(event) => setDestination(event.target.value)} placeholder="직접 입력" className="w-full rounded-lg border border-[#E2E5E9] px-3 py-2.5 text-sm outline-none focus:border-[#243B5A]" />
      </div>
      <div className="space-y-2">
        <p className="text-xs font-bold text-[#475569]">사용목적</p>
        <Chips items={purposeChips} value={purpose} onPick={setPurpose} />
        <input value={purpose} onChange={(event) => setPurpose(event.target.value)} placeholder="직접 입력" className="w-full rounded-lg border border-[#E2E5E9] px-3 py-2.5 text-sm outline-none focus:border-[#243B5A]" />
      </div>

      <div className="rounded-lg border border-[#E2E5E9] bg-[#F8FAFC]">
        <label className="flex cursor-pointer items-start gap-2 px-3 py-3 text-xs font-semibold text-[#243B5A]">
          <input type="checkbox" checked={safetyOk} onChange={(event) => onSafety(event.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-[#243B5A]" />
          <span>과속 및 일방통행 안내를 확인했고 안전수칙을 준수하겠습니다. <span className="font-normal text-[#94A3B8]">(오늘 하루 유지)</span></span>
        </label>
        <button type="button" onClick={() => setShowGuide((v) => !v)} className="w-full border-t border-[#E2E5E9] px-3 py-2 text-left text-[11px] font-bold text-[#64748B]">
          {showGuide ? '안내 그림 접기' : '안내 그림 보기'}
        </button>
        {/* 눌렀을 때만 이미지 로드 → 전송량 절약 */}
        {showGuide && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src="/yard_road.webp" alt="사업장 차량 운행 및 과속·일방통행 안전 안내" className="block h-auto w-full rounded-b-lg" />
        )}
      </div>
    </Sheet>
  );
}

/* ───────── 주차하기 (지도) ───────── */
function ParkSheet({ row, busy, initial, others, onClose, onSubmit }: {
  row: UsageRow; busy: boolean; initial: MapPoint | null; others: Pin[]; onClose: () => void; onSubmit: (point: MapPoint, remarks: string) => void;
}) {
  const [point, setPoint] = useState<MapPoint | null>(initial);
  const [remarks, setRemarks] = useState('');

  return (
    <Sheet
      title={`${row.vehicle_number} 주차`}
      onClose={onClose}
      footer={
        <button type="button" disabled={!point || busy} onClick={() => point && onSubmit(point, remarks)} className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#243B5A] text-sm font-bold text-white disabled:opacity-40">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ParkingSquare className="h-4 w-4" />} {point ? '이 위치에 주차 완료' : '지도에서 위치를 눌러주세요'}
        </button>
      }
    >
      <div className="space-y-2">
        <p className="text-[11px] text-[#64748B]">{initial ? '마지막 주차 위치에서 시작합니다. 같은 자리면 바로 완료를 누르세요.' : '지도에서 주차한 곳을 누르면 배지가 이동합니다.'} 배지를 끌어서 미세 조정할 수 있어요.</p>
        {PARKING_ZONES.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {PARKING_ZONES.map((zone) => (
              <button key={zone.name} type="button" onClick={() => { setPoint({ x: zone.x, y: zone.y }); setRemarks((prev) => prev || zone.name); }} className="rounded-full border border-[#E2E5E9] bg-white px-3 py-1.5 text-xs font-semibold text-[#475569]">{zone.name}</button>
            ))}
          </div>
        )}
        <VehicleParkingMap pins={others} draft={point} draftVehicleNumber={row.vehicle_number} onDraftChange={setPoint} />
      </div>
      <input value={remarks} onChange={(event) => setRemarks(event.target.value)} placeholder="메모 (선택) 예: 키는 사무실" className="w-full rounded-lg border border-[#E2E5E9] px-3 py-2.5 text-sm outline-none focus:border-[#243B5A]" />
    </Sheet>
  );
}
