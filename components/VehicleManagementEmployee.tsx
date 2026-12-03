'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, CarFront, Loader2, MapPin, ParkingSquare, RefreshCw } from 'lucide-react';
import { supabase } from '@/lib/supabase';

type VehicleRow = {
  id: string;
  vehicle_number: string;
  created_at?: string;
};

type VehicleUsageRow = {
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
  parking_updated_by_id?: string | null;
  parking_updated_by_name?: string | null;
  created_at?: string;
};

type DriverRow = {
  id: string;
  name: string;
  yard_cert_details?: Array<{ name?: string }>;
};

type VehicleForm = {
  destination: string;
  purpose: string;
  parkingPlace: string;
  parkNow: boolean;
};

type Props = {
  currentUser: { id: string; name: string; role?: string } | null;
};

const EMPTY_FORM: VehicleForm = {
  destination: '',
  purpose: '',
  parkingPlace: '',
  parkNow: false,
};

const SELECT_USAGE = 'id, vehicle_id, vehicle_number, user_id, user_name, used_at, destination, purpose, is_parked, parking_remarks, parking_updated_by_id, parking_updated_by_name, created_at';

export default function VehicleManagementEmployee({ currentUser }: Props) {
  const [vehicles, setVehicles] = useState<VehicleRow[]>([]);
  const [usageRows, setUsageRows] = useState<VehicleUsageRow[]>([]);
  const [drivers, setDrivers] = useState<DriverRow[]>([]);
  const [forms, setForms] = useState<Record<string, VehicleForm>>({});
  const [safetyChecked, setSafetyChecked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [savingVehicleId, setSavingVehicleId] = useState('');
  const [notice, setNotice] = useState<{ type: 'success' | 'error' | 'warning'; message: string } | null>(null);

  const currentId = String(currentUser?.id || '');
  const currentName = String(currentUser?.name || '').trim();

  const notify = useCallback((message: string, type: 'success' | 'error' | 'warning' = 'success') => {
    setNotice({ message, type });
  }, []);

  const loadVehicleData = useCallback(async () => {
    setLoading(true);
    try {
      const [vehicleResult, usageResult, driverResult] = await Promise.all([
        supabase
          .from('work_vehicles')
          .select('id, vehicle_number, created_at')
          .order('vehicle_number', { ascending: true }),
        supabase
          .from('work_vehicle_usage')
          .select(SELECT_USAGE)
          .order('used_at', { ascending: false }),
        supabase
          .from('app_users')
          .select('id, name, yard_cert_details'),
      ]);

      if (vehicleResult.error) throw vehicleResult.error;
      if (usageResult.error) throw usageResult.error;
      if (driverResult.error) throw driverResult.error;

      setVehicles((vehicleResult.data || []) as VehicleRow[]);
      setUsageRows((usageResult.data || []) as VehicleUsageRow[]);
      setDrivers(((driverResult.data || []) as any[]).map((row) => ({
        id: String(row.id),
        name: String(row.name || ''),
        yard_cert_details: Array.isArray(row.yard_cert_details) ? row.yard_cert_details : [],
      })));
    } catch (error: any) {
      notify(`차량 정보를 불러오지 못했습니다. ${error?.message || ''}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadVehicleData();
  }, [loadVehicleData]);

  const isEligibleDriver = useMemo(() => drivers.some((driver) => {
    const matchesUser = (currentId && driver.id === currentId)
      || (currentName && driver.name.trim() === currentName);
    const hasTraining = (driver.yard_cert_details || []).some((cert) =>
      String(cert?.name || '').replace(/\s/g, '').includes('작업용차량운전자교육')
    );
    return Boolean(matchesUser && hasTraining);
  }), [drivers, currentId, currentName]);

  // 차량별 가장 최근 사용 이력만 현재 상태 판정에 사용합니다.
  const latestUsageByVehicle = useMemo(() => {
    const latest = new Map<string, VehicleUsageRow>();
    [...usageRows]
      .sort((a, b) => String(b.used_at).localeCompare(String(a.used_at)))
      .forEach((row) => {
        if (!latest.has(row.vehicle_id)) latest.set(row.vehicle_id, row);
      });
    return latest;
  }, [usageRows]);

  const updateForm = (vehicleId: string, patch: Partial<VehicleForm>) => {
    setForms((previous) => ({
      ...previous,
      [vehicleId]: { ...(previous[vehicleId] || EMPTY_FORM), ...patch },
    }));
  };

  const registerVehicle = async (vehicle: VehicleRow) => {
    const form = forms[vehicle.id] || EMPTY_FORM;

    if (!safetyChecked) {
      notify('과속 및 일방통행 안내를 확인한 뒤 등록할 수 있습니다.', 'warning');
      return;
    }
    if (!currentUser || !currentId || !currentName) {
      notify('로그인 사용자 정보를 확인할 수 없습니다.', 'error');
      return;
    }
    if (!isEligibleDriver) {
      notify('작업용차량운전자교육 자격이 확인된 직원만 차량을 사용할 수 있습니다.', 'warning');
      return;
    }
    if (!form.destination.trim() || !form.purpose.trim()) {
      notify('사용장소와 사용목적을 입력해주세요.', 'warning');
      return;
    }
    if (form.parkNow && !form.parkingPlace.trim()) {
      notify('주차를 선택한 경우 주차장소를 입력해주세요.', 'warning');
      return;
    }

    const latest = latestUsageByVehicle.get(vehicle.id);
    if (latest && !latest.is_parked) {
      notify(`이미 운행 중인 차량입니다. 현재 운전자: ${latest.user_name}`, 'warning');
      return;
    }

    setSavingVehicleId(vehicle.id);
    try {
      const now = new Date().toISOString();
      const payload = {
        vehicle_id: vehicle.id,
        vehicle_number: vehicle.vehicle_number,
        user_id: currentId,
        user_name: currentName,
        used_at: now,
        mileage: null,
        destination: form.destination.trim(),
        purpose: form.purpose.trim(),
        maintenance_start_date: null,
        maintenance_end_date: null,
        is_business_trip: false,
        is_parked: form.parkNow,
        parking_remarks: form.parkNow ? form.parkingPlace.trim() : null,
        ...(form.parkNow ? {
          parking_updated_by_id: currentId,
          parking_updated_by_name: currentName,
          updated_at: now,
        } : {}),
      };

      const { data, error } = await supabase
        .from('work_vehicle_usage')
        .insert(payload)
        .select(SELECT_USAGE)
        .single();
      if (error) throw error;

      setUsageRows((previous) => [data as VehicleUsageRow, ...previous]);
      setForms((previous) => ({ ...previous, [vehicle.id]: { ...EMPTY_FORM } }));
      notify(form.parkNow ? '차량 사용 및 주차 상태를 등록했습니다.' : '차량 운행을 등록했습니다.');
    } catch (error: any) {
      notify(`차량 등록에 실패했습니다. ${error?.message || ''}`, 'error');
    } finally {
      setSavingVehicleId('');
    }
  };

  const parkVehicle = async (row: VehicleUsageRow, parkingPlace: string) => {
    if (row.user_id !== currentId && row.user_name.trim() !== currentName) {
      notify('차량을 등록한 운전자만 주차 처리할 수 있습니다.', 'warning');
      return;
    }
    if (!parkingPlace.trim()) {
      notify('주차장소를 입력해주세요.', 'warning');
      return;
    }

    setSavingVehicleId(row.vehicle_id);
    try {
      const now = new Date().toISOString();
      const { data, error } = await supabase
        .from('work_vehicle_usage')
        .update({
          is_parked: true,
          parking_remarks: parkingPlace.trim(),
          parking_updated_by_id: currentId || null,
          parking_updated_by_name: currentName || null,
          updated_at: now,
        })
        .eq('id', row.id)
        .eq('is_parked', false)
        .select(SELECT_USAGE)
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('이미 주차 처리되었거나 변경된 차량입니다. 새로고침해주세요.');
      setUsageRows((previous) => previous.map((item) => item.id === row.id ? data as VehicleUsageRow : item));
      notify('주차 상태를 저장했습니다.');
    } catch (error: any) {
      notify(`주차 처리에 실패했습니다. ${error?.message || ''}`, 'error');
    } finally {
      setSavingVehicleId('');
    }
  };

  return (
    <div className="w-full space-y-3 bg-[#F5F6F8] p-2 text-[#1F2937] sm:p-3">
      <section className="overflow-hidden rounded-xl border border-[#E2E5E9] bg-white">
        <div className="border-b border-[#E2E5E9] px-3 py-2">
          <h2 className="flex items-center gap-2 text-sm font-bold text-[#243B5A]">
            <CarFront className="h-4 w-4" /> 차량 안전 안내
          </h2>
          <p className="mt-1 text-[11px] text-[#64748B]">안내 그림을 확인하고 과속 및 일방통행 준수사항에 체크해주세요.</p>
        </div>
        <div className="bg-white p-2">
         <img
  src="/yard_road.png"
  alt="사업장 차량 운행 및 과속·일방통행 안전 안내"
  className="block h-auto max-h-[70vh] w-full max-w-full rounded-lg object-contain"
/>
        </div>
        <label className="flex cursor-pointer items-start gap-2 border-t border-[#E2E5E9] bg-[#F8FAFC] px-3 py-3 text-xs font-semibold text-[#243B5A]">
          <input
            type="checkbox"
            checked={safetyChecked}
            onChange={(event) => setSafetyChecked(event.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-[#243B5A]"
          />
          <span>과속 및 일방통행 안내를 확인했고 안전수칙을 준수하겠습니다.</span>
        </label>
      </section>

      {notice && (
        <div role="status" className={`rounded-lg border px-3 py-2 text-xs ${notice.type === 'error' ? 'border-red-200 bg-red-50 text-red-700' : notice.type === 'warning' ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-emerald-200 bg-emerald-50 text-emerald-700'}`}>
          {notice.message}
        </div>
      )}

      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-1">
          <div>
            <h2 className="text-sm font-bold text-[#243B5A]">사용 가능 차량</h2>
            <p className="text-[11px] text-[#64748B]">차량을 선택하는 별도 창 없이 각 차량 아래에서 바로 입력합니다.</p>
          </div>
          <button
            type="button"
            onClick={() => void loadVehicleData()}
            disabled={loading}
            className="flex h-8 shrink-0 items-center gap-1 rounded-lg border border-[#E2E5E9] bg-white px-2 text-[11px] font-semibold text-[#475569] disabled:opacity-50"
          >
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            새로고침
          </button>
        </div>

        {loading ? (
          <div className="rounded-xl border border-[#E2E5E9] bg-white py-10 text-center text-xs text-[#64748B]">차량 정보를 불러오는 중입니다.</div>
        ) : vehicles.length === 0 ? (
          <div className="rounded-xl border border-[#E2E5E9] bg-white py-10 text-center text-xs text-[#64748B]">등록된 차량이 없습니다. 관리자에게 문의해주세요.</div>
        ) : vehicles.map((vehicle) => {
          const latest = latestUsageByVehicle.get(vehicle.id);
          const isInUse = Boolean(latest && !latest.is_parked);
          const isParked = Boolean(latest?.is_parked);
          const statusLabel = isInUse ? '운행중' : isParked ? '주차' : '운행가능';
          const form = forms[vehicle.id] || EMPTY_FORM;
          const activeDriverOwns = Boolean(latest && !latest.is_parked && ((latest.user_id && latest.user_id === currentId) || latest.user_name.trim() === currentName));
          const isSaving = savingVehicleId === vehicle.id;

          return (
            <article key={vehicle.id} className="overflow-hidden rounded-xl border border-[#E2E5E9] bg-white shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E5E9] bg-[#F8FAFC] px-3 py-2.5">
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-bold text-[#1F2937]">{vehicle.vehicle_number}</h3>
                  <p className="mt-0.5 text-[11px] text-[#64748B]">운전자: {latest?.user_name || '-'}</p>
                </div>
                <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-bold ${isInUse ? 'bg-amber-100 text-amber-800' : isParked ? 'bg-slate-200 text-slate-700' : 'bg-emerald-100 text-emerald-800'}`}>
                  {statusLabel}
                </span>
              </div>

              {isInUse ? (
                <div className="space-y-2 p-3">
                  <div className="grid grid-cols-1 gap-1 text-xs sm:grid-cols-2">
                    <p className="flex items-center gap-1 text-[#475569]"><MapPin className="h-3.5 w-3.5 shrink-0" /> 사용장소: {latest?.destination || '-'}</p>
                    <p className="text-[#475569]">목적: {latest?.purpose || '-'}</p>
                  </div>
                  {activeDriverOwns && (
                    <InlineParkingForm
                      disabled={!safetyChecked || isSaving}
                      saving={isSaving}
                      onSave={(place) => void parkVehicle(latest!, place)}
                    />
                  )}
                  {!activeDriverOwns && <p className="text-[11px] text-[#64748B]">현재 운행 중인 차량입니다.</p>}
                </div>
              ) : (
                <div className="space-y-2.5 p-3">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <label className="space-y-1">
                      <span className="block text-[11px] font-semibold text-[#475569]">사용장소</span>
                      <input value={form.destination} onChange={(event) => updateForm(vehicle.id, { destination: event.target.value })} disabled={!safetyChecked || !isEligibleDriver || isSaving} placeholder="사용장소" className="w-full rounded-lg border border-[#E2E5E9] bg-white px-3 py-2 text-xs outline-none focus:border-[#243B5A] disabled:bg-[#F1F5F9] disabled:text-[#94A3B8]" />
                    </label>
                    <label className="space-y-1">
                      <span className="block text-[11px] font-semibold text-[#475569]">사용목적</span>
                      <input value={form.purpose} onChange={(event) => updateForm(vehicle.id, { purpose: event.target.value })} disabled={!safetyChecked || !isEligibleDriver || isSaving} placeholder="사용목적" className="w-full rounded-lg border border-[#E2E5E9] bg-white px-3 py-2 text-xs outline-none focus:border-[#243B5A] disabled:bg-[#F1F5F9] disabled:text-[#94A3B8]" />
                    </label>
                    <label className="space-y-1">
                      <span className="block text-[11px] font-semibold text-[#475569]">주차장소</span>
                      <input value={form.parkingPlace} onChange={(event) => updateForm(vehicle.id, { parkingPlace: event.target.value })} disabled={!safetyChecked || !isEligibleDriver || !form.parkNow || isSaving} placeholder="주차장소" className="w-full rounded-lg border border-[#E2E5E9] bg-white px-3 py-2 text-xs outline-none focus:border-[#243B5A] disabled:bg-[#F1F5F9] disabled:text-[#94A3B8]" />
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-[#475569]">
                      <input type="checkbox" checked={form.parkNow} onChange={(event) => updateForm(vehicle.id, { parkNow: event.target.checked })} disabled={!safetyChecked || !isEligibleDriver || isSaving} className="h-4 w-4 accent-[#243B5A]" />
                      <ParkingSquare className="h-4 w-4" /> 주차 상태로 등록
                    </label>
                    <button
                      type="button"
                      onClick={() => void registerVehicle(vehicle)}
                      disabled={!safetyChecked || !isEligibleDriver || isSaving || !currentUser}
                      className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-[#243B5A] px-4 text-xs font-bold text-white hover:bg-[#1B2E47] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                      등록
                    </button>
                  </div>
                  {!isEligibleDriver && <p className="text-[11px] text-amber-700">작업용차량운전자교육 자격이 확인된 직원만 등록할 수 있습니다.</p>}
                  {!safetyChecked && <p className="text-[11px] text-amber-700">상단 안전 안내 체크 후 입력 및 등록할 수 있습니다.</p>}
                </div>
              )}

              {isParked && latest?.parking_remarks && (
                <div className="border-t border-[#E2E5E9] px-3 py-2 text-[11px] text-[#64748B]">
                  최근 주차장소: {latest.parking_remarks}
                </div>
              )}
            </article>
          );
        })}
      </section>

      <p className="px-1 text-[10px] leading-relaxed text-[#94A3B8]">차량 운전자 자격은 기존 작업용차량운전자교육 등록 정보를 확인합니다. 차량 등록 및 주차 기록은 기존 차량 사용 이력에 저장됩니다.</p>
    </div>
  );
}

function InlineParkingForm({
  disabled,
  saving,
  onSave,
}: {
  disabled: boolean;
  saving: boolean;
  onSave: (place: string) => void;
}) {
  const [parkingPlace, setParkingPlace] = useState('');
  return (
    <div className="flex flex-col gap-2 border-t border-dashed border-[#E2E5E9] pt-2 sm:flex-row">
      <input
        value={parkingPlace}
        onChange={(event) => setParkingPlace(event.target.value)}
        disabled={disabled}
        placeholder="주차장소 입력"
        className="min-w-0 flex-1 rounded-lg border border-[#E2E5E9] px-3 py-2 text-xs outline-none focus:border-[#243B5A] disabled:bg-[#F1F5F9]"
      />
      <button
        type="button"
        onClick={() => onSave(parkingPlace)}
        disabled={disabled || !parkingPlace.trim()}
        className="inline-flex h-9 shrink-0 items-center justify-center gap-1 rounded-lg border border-[#243B5A] bg-white px-3 text-xs font-bold text-[#243B5A] disabled:opacity-40"
      >
        <ParkingSquare className="h-3.5 w-3.5" /> 주차 완료
      </button>
    </div>
  );
}
