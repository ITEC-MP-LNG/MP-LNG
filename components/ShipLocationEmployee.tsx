'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Anchor, Compass, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { getTankLinkedCommissioningStatus, STATUS_LIST } from '@/components/ShipInfo';

type EmployeeShip = {
  id: string;
  sort_order?: number | null;
  ship_no: string;
  ship_name: string;
  shipowner?: string | null;
  dock?: string | null;
  map_x?: number | null;
  map_y?: number | null;
  rotation?: number | null;
  tank_status?: any;
};

type ShipCoord = { x: number; y: number };

export default function ShipLocationEmployee() {
  const [ships, setShips] = useState<EmployeeShip[]>([]);
  const [coords, setCoords] = useState<Record<string, ShipCoord>>({});
  const [selectedShipId, setSelectedShipId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchShips = useCallback(async () => {
    setLoading(true);
    try {
      // 직원용 배치도에 필요한 열만 조회합니다. 제원 상세/Status 화면 데이터는 조회하지 않습니다.
      const { data, error } = await supabase
        .from('ships')
        .select('id, sort_order, ship_no, ship_name, shipowner, dock, map_x, map_y, rotation, tank_status')
        .order('sort_order', { ascending: true, nullsFirst: false })
        .order('ship_no', { ascending: true });

      if (error) {
        console.error('직원 호선 배치도 조회 오류:', error);
        return;
      }

      const rows = (data ?? []) as EmployeeShip[];
      setShips(rows);
      const initialCoords: Record<string, ShipCoord> = {};
      rows.forEach((ship, index) => {
        initialCoords[ship.id] = {
          x: ship.map_x ?? (0.1 + (index % 4) * 0.2),
          y: ship.map_y ?? (0.2 + Math.floor(index / 4) * 0.15),
        };
      });
      setCoords(initialCoords);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchShips();
  }, [fetchShips]);

  useEffect(() => () => {
    if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
  }, []);

  // ShipInfo와 동일한 판정: STATUS_LIST의 모든 공정이 완료된 호선은 배치도에서 제외합니다.
  const isCommissioningComplete = (ship: EmployeeShip) => {
    const processStatuses = getTankLinkedCommissioningStatus(ship.tank_status);
    return STATUS_LIST.every((step) => processStatuses[step] === '완료');
  };

  const visibleShips = ships.filter((ship) => !isCommissioningComplete(ship));
  const selectedShip = visibleShips.find((ship) => ship.id === selectedShipId) ?? null;
  const startLongPress = (shipId: string) => {
    if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = setTimeout(() => setSelectedShipId(shipId), 3000);
  };
  const cancelLongPress = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2 rounded-xl border border-[#E2E5E9] bg-white p-2.5">
        <div className="rounded-lg bg-[#243B5A]/10 p-2 text-[#243B5A]"><Compass className="h-5 w-5" /></div>
        <div>
          <h2 className="text-sm font-bold text-[#1F2937]">Yard 호선 배치도</h2>
          <p className="text-[11px] text-[#64748B]">호선을 더블클릭하거나 3초간 길게 누르면 호선 정보를 확인할 수 있습니다.</p>
        </div>
      </div>

      <div className="relative w-full select-none overflow-hidden rounded-2xl border-2 border-[#243B5A]/20 bg-slate-900 shadow-xl" style={{ aspectRatio: '16 / 9' }}>
        <img src="/HDHS yard.png" alt="조선소 호선 배치도" draggable={false} className="pointer-events-none absolute inset-0 h-full w-full object-fill" />
        {loading && <div className="absolute inset-0 z-20 flex items-center justify-center bg-slate-900/30 text-sm font-semibold text-white">호선 배치도를 불러오는 중입니다.</div>}
        {!loading && visibleShips.length === 0 && <div className="absolute inset-0 z-20 flex items-center justify-center bg-slate-900/30 text-sm font-semibold text-white">표시할 호선 정보가 없습니다.</div>}

        {visibleShips.map((ship) => {
          const coord = coords[ship.id] ?? { x: ship.map_x ?? 0.5, y: ship.map_y ?? 0.5 };
          const isSelected = selectedShipId === ship.id;
          return (
            <div
              key={ship.id}
              role="button"
              tabIndex={0}
              aria-label={`${ship.ship_no} 호선 정보 보기`}
              className={`absolute cursor-pointer transition-transform ${isSelected ? 'z-30' : 'z-10'}`}
              style={{ left: `${coord.x * 100}%`, top: `${coord.y * 100}%`, transform: `translate(-50%, -50%) rotate(${ship.rotation || 0}deg)`, touchAction: 'pan-x pan-y' }}
              onDoubleClick={(event) => { event.stopPropagation(); setSelectedShipId(ship.id); }}
              onTouchStart={(event) => { event.stopPropagation(); startLongPress(ship.id); }}
              onTouchEnd={cancelLongPress}
              onTouchMove={cancelLongPress}
              onTouchCancel={cancelLongPress}
              onContextMenu={(event) => event.preventDefault()}
              onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedShipId(ship.id); } }}
            >
              <div className={`flex items-center justify-between border shadow-md backdrop-blur-xs ${isSelected ? 'border-white bg-orange-700 text-white ring-2 ring-white/80' : 'border-orange-400 bg-orange-600 text-white'}`} style={{ clipPath: 'polygon(0% 50%, 15% 0%, 90% 0%, 100% 15%, 100% 85%, 90% 100%, 15% 100%)', width: 'clamp(42px, 6.2cqw, 78px)', height: 'clamp(15px, 2.2cqw, 26px)', paddingLeft: 'clamp(6px, 0.9cqw, 11px)', paddingRight: 'clamp(4px, 0.5cqw, 8px)', borderRadius: '3px' }}>
                <Anchor className="shrink-0 text-orange-200" style={{ width: 'clamp(8px, 1.1cqw, 13px)', height: 'clamp(8px, 1.1cqw, 13px)' }} />
                <span className="truncate font-mono font-bold tracking-tight text-white" style={{ fontSize: 'clamp(7px, 0.95cqw, 11px)' }}>{ship.ship_no}</span>
              </div>
            </div>
          );
        })}
      </div>

      {selectedShip && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/40 p-4" onClick={() => setSelectedShipId(null)}>
          <div role="dialog" aria-modal="true" aria-label="호선 제원 정보" className="w-full max-w-xs space-y-3 rounded-2xl border border-[#E2E5E9] bg-white p-4 text-xs text-[#1F2937] shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-[#E2E5E9] pb-2">
              <span className="font-mono text-sm font-bold text-[#243B5A]">Ship #{selectedShip.ship_no}</span>
              <button type="button" onClick={() => setSelectedShipId(null)} aria-label="닫기" className="rounded-lg p-1 text-[#64748B] hover:bg-slate-100"><X className="h-4 w-4" /></button>
            </div>
            <div className="space-y-2">
              <div className="truncate text-sm font-bold">{selectedShip.ship_name || '-'}</div>
              <div className="flex justify-between gap-3 text-[#64748B]"><span>선주사</span><strong className="text-right text-[#1F2937]">{selectedShip.shipowner || '-'}</strong></div>
              <div className="flex justify-between gap-3 text-[#64748B]"><span>현재 위치</span><strong className="text-right text-[#243B5A]">{selectedShip.dock || '-'}</strong></div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
