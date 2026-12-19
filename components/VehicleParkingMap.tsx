'use client';

import { useRef } from 'react';
import { CarFront, Truck } from 'lucide-react';

export type VehicleKind = 'truck' | 'staria1' | 'staria2' | 'car';

export type MapPin = {
  id: string;
  x: number; // 0~1 (이미지 가로 비율)
  y: number; // 0~1 (이미지 세로 비율)
  vehicleNumber: string;
  muted?: boolean; // 운행중이라 "마지막 위치"만 알 때
};

export type MapPoint = { x: number; y: number };

export const MAP_IMAGE_SRC = '/HDHS yard.webp';

export function vehicleKind(vehicleNumber: string): VehicleKind {
  if (/포터|화물|트럭|truck/i.test(vehicleNumber)) return 'truck';
  if (/스타리아\s*2/i.test(vehicleNumber)) return 'staria2';
  if (/스타리아\s*1/i.test(vehicleNumber)) return 'staria1';
  return 'car';
}

const KIND_COLOR: Record<VehicleKind, string> = {
  truck: 'bg-amber-600',
  staria1: 'bg-sky-600',
  staria2: 'bg-violet-600',
  car: 'bg-[#243B5A]',
};

function Badge({ vehicleNumber, muted, active }: { vehicleNumber: string; muted?: boolean; active?: boolean }) {
  const kind = vehicleKind(vehicleNumber);
  const Icon = kind === 'truck' ? Truck : CarFront;
  return (
    <span className={`relative flex h-9 w-9 items-center justify-center rounded-full border-2 border-white text-white shadow-lg ${KIND_COLOR[kind]} ${muted ? 'opacity-50' : ''} ${active ? 'ring-4 ring-emerald-400/70' : ''}`}>
      <Icon className="h-5 w-5" />
      {(kind === 'staria1' || kind === 'staria2') && (
        <span className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full border border-white bg-slate-900 text-[9px] font-black">
          {kind === 'staria2' ? '2' : '1'}
        </span>
      )}
    </span>
  );
}

type Props = {
  pins: MapPin[];
  /** 지정하면 "내 차량 배지"가 나타나고 탭/드래그로 옮길 수 있습니다. */
  draft?: MapPoint | null;
  draftVehicleNumber?: string;
  onDraftChange?: (point: MapPoint) => void;
};

const clamp = (v: number) => Math.min(1, Math.max(0, v));

/**
 * 데이터를 직접 불러오지 않는 순수 표시용 지도입니다. (호출 0회)
 * - 이미지 원본 비율을 유지합니다 (object-fill 로 인한 찌그러짐 없음).
 * - onDraftChange 가 있으면: 지도를 탭하면 배지가 이동하고, 배지를 끌어서 미세 조정할 수 있습니다.
 */
export default function VehicleParkingMap({ pins = [], draft, draftVehicleNumber, onDraftChange }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const editable = Boolean(onDraftChange);

  const toPoint = (clientX: number, clientY: number): MapPoint | null => {
    const rect = boxRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return null;
    return { x: clamp((clientX - rect.left) / rect.width), y: clamp((clientY - rect.top) / rect.height) };
  };

  return (
    <div ref={boxRef} className="relative w-full select-none overflow-hidden rounded-xl bg-slate-900">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={MAP_IMAGE_SRC} alt="조선소 야드 배치도" draggable={false} loading="lazy" className="pointer-events-none block h-auto w-full" />

      {editable && (
        <div
          className="absolute inset-0"
          onClick={(event) => {
            const point = toPoint(event.clientX, event.clientY);
            if (point) onDraftChange!(point);
          }}
        />
      )}

      {pins.map((pin) => (
        <div key={pin.id} className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2" style={{ left: `${pin.x * 100}%`, top: `${pin.y * 100}%` }} title={pin.vehicleNumber}>
          <Badge vehicleNumber={pin.vehicleNumber} muted={pin.muted} />
          <span className="absolute left-1/2 top-full mt-0.5 -translate-x-1/2 whitespace-nowrap rounded bg-white/90 px-1 text-[9px] font-bold text-slate-800">
            {pin.vehicleNumber.slice(-4)}
          </span>
        </div>
      ))}

      {editable && draft && (
        <div
          className="absolute z-20 -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none p-2 active:cursor-grabbing"
          style={{ left: `${draft.x * 100}%`, top: `${draft.y * 100}%` }}
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => {
            dragging.current = true;
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (!dragging.current) return;
            const point = toPoint(event.clientX, event.clientY);
            if (point) onDraftChange!(point);
          }}
          onPointerUp={(event) => {
            dragging.current = false;
            event.currentTarget.releasePointerCapture(event.pointerId);
          }}
          onPointerCancel={() => { dragging.current = false; }}
        >
          <Badge vehicleNumber={draftVehicleNumber || ''} active />
        </div>
      )}
    </div>
  );
}
