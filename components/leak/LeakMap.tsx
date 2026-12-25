'use client';

// Leak 도면(TK1 / TK2~4 / DF) + ★ 표시. 목록 화면과 등록 화면(위치 찍기)에서 같이 씁니다.

import React, { useEffect, useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { LEAK_MAPS, type LeakMapId } from '@/lib/leak';

export type LeakMapMarker = {
  key: string;
  x: number;
  y: number;
  label?: string;
  color: string;
  dashed?: boolean;
  selected?: boolean;
  dim?: boolean;
};

const ZOOMS = [1, 1.5, 2, 3];

export function starPath(cx: number, cy: number, r: number) {
  const pts: string[] = [];
  for (let i = 0; i < 10; i += 1) {
    const rr = i % 2 === 0 ? r : r * 0.45;
    const a = (Math.PI / 5) * i - Math.PI / 2;
    pts.push(`${(cx + rr * Math.cos(a)).toFixed(1)},${(cy + rr * Math.sin(a)).toFixed(1)}`);
  }
  return `M${pts.join('L')}Z`;
}

export default function LeakMap({
  mapId,
  markers,
  showLabels = true,
  onMarkerClick,
  onMapClick,
  onBackgroundClick,
  toolbarLeft,
}: {
  mapId: LeakMapId;
  markers: LeakMapMarker[];
  showLabels?: boolean | 'auto';
  onMarkerClick?: (key: string) => void;
  onMapClick?: (x: number, y: number) => void; // 위치 찍기 (도면 좌표)
  onBackgroundClick?: () => void;
  toolbarLeft?: React.ReactNode;
}) {
  const map = LEAK_MAPS[mapId];
  const [zoom, setZoom] = useState(1);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [boxWidth, setBoxWidth] = useState(360);

  // 실제 폭을 재서 확대 배율과 상관없이 ★·라벨이 화면에서 같은 크기로 보이게 합니다.
  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w) setBoxWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const unit = map.width / (boxWidth * zoom); // 화면 1px = 도면 몇 단위
  const labelsOn = showLabels === 'auto' ? zoom >= 2 || markers.length <= 8 : showLabels;

  const handleSvgClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (onMapClick && svgRef.current) {
      const pt = svgRef.current.createSVGPoint();
      pt.x = e.clientX;
      pt.y = e.clientY;
      const ctm = svgRef.current.getScreenCTM();
      if (ctm) {
        const p = pt.matrixTransform(ctm.inverse());
        onMapClick(Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10);
        return;
      }
    }
    onBackgroundClick?.();
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">{toolbarLeft}</div>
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
      <div ref={boxRef} className="overflow-auto rounded-lg border border-[#E2E5E9] bg-white">
        <div style={{ width: `${zoom * 100}%` }}>
          <svg
            ref={svgRef}
            viewBox={`0 0 ${map.width} ${map.height}`}
            className={`block w-full h-auto select-none ${onMapClick ? 'cursor-crosshair' : ''}`}
            onClick={handleSvgClick}
          >
            <image href={`/leak/maps/${mapId}.svg`} x={0} y={0} width={map.width} height={map.height} />
            {markers.map((m) => {
              const r = (m.selected ? 11 : 7.5) * unit;
              const fs = 10 * unit;
              const label = m.label || '';
              const lw = label.length * fs * 0.62 + 6 * unit;
              const showLabel = !!label && (labelsOn || m.selected);
              return (
                <g
                  key={m.key}
                  opacity={m.dim ? 0.3 : 1}
                  className={onMarkerClick ? 'cursor-pointer' : undefined}
                  onClick={(e) => {
                    if (!onMarkerClick) return;
                    e.stopPropagation();
                    onMarkerClick(m.key);
                  }}
                >
                  {m.selected && <circle cx={m.x} cy={m.y} r={17 * unit} fill="none" stroke="#2563EB" strokeWidth={2.5 * unit} />}
                  {onMarkerClick && <circle cx={m.x} cy={m.y} r={16 * unit} fill="transparent" />}
                  <path d={starPath(m.x, m.y, r)} fill={m.color} stroke="#fff" strokeWidth={1 * unit} />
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
                        stroke={m.color}
                        strokeWidth={0.8 * unit}
                        strokeDasharray={m.dashed ? `${3 * unit} ${2 * unit}` : undefined}
                      />
                      <text x={m.x + r + 3 * unit} y={m.y - r - fs * 0.25} fontSize={fs} fill={m.color} fontWeight={700}>
                        {label}
                      </text>
                    </>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      </div>
    </div>
  );
}
