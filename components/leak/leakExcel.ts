'use client';

// Leak 현황 엑셀 다운로드 — 바탕화면 'Leak 목록.xlsx'와 같은 구성
//  LEAK 현황 / LEAK 비공식현황 / DF LEAK 현황 (목록)
//  TK1~TK4, DF (도면 + ★), 'TKx leak 사진' (위치·반응·결함 사진 블록)

import type ExcelJSType from 'exceljs';
import { starPath } from '@/components/leak/LeakMap';
import {
  LEAK_MAPS,
  LEAK_SLOTS,
  LEAK_TANKS,
  SHIP_KIND_LABEL,
  leakPhotoUrl,
  mapOfTank,
  type LeakRecord,
  type LeakShipKind,
  type LeakTank,
} from '@/lib/leak';

const FONT = { name: '맑은 고딕', size: 11 };
const THIN = { style: 'thin' as const, color: { argb: 'FF000000' } };
const BORDER = { top: THIN, left: THIN, bottom: THIN, right: THIN };
const HEADER_FILL = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FFDDEBF7' } };
const YELLOW_FILL = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FFFFFF00' } };

const tkNo = (t: LeakTank) => (t === 'DF' ? 'DF' : Number(t.slice(2)));
const numOrText = (v: string) => (/^\d+$/.test(v) ? Number(v) : v);
const wallText = (w: string) => (w ? `${w} wall` : '');

// ── 인쇄 설정 (A4) ──
const PAPER_A4 = 9;
const MARGINS = { left: 0.4, right: 0.4, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 };

function listSheet(
  wb: ExcelJSType.Workbook,
  name: string,
  rows: LeakRecord[],
  opts: { extraHeader?: string; extra?: (r: LeakRecord) => string; highlight?: boolean; df?: boolean },
) {
  const ws = wb.addWorksheet(name, {
    pageSetup: { paperSize: PAPER_A4, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true, margins: MARGINS, printTitlesRow: '1:2' },
  });
  ws.getColumn(1).width = 4.4;
  [2, 3, 4, 5, 6, 7].forEach((c) => (ws.getColumn(c).width = 10));
  ws.getColumn(8).width = 14;
  ws.mergeCells('A1:G1');
  const title = ws.getCell('A1');
  title.value = '호선별 Leak 현황';
  title.font = { ...FONT, size: 14, bold: true };
  title.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 30;
  const headers = ['No.', '호선', 'TK. No', 'Lv.', 'Wall', 'Welding\nType', 'Defect\nType'];
  if (opts.extraHeader) headers.push(opts.extraHeader);
  const hr = ws.getRow(2);
  hr.height = 33;
  headers.forEach((h, i) => {
    const c = hr.getCell(i + 1);
    c.value = h;
    c.font = FONT;
    c.fill = HEADER_FILL;
    c.border = BORDER;
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  });
  let start = 3;
  rows.forEach((r, i) => {
    const row = ws.getRow(3 + i);
    const defect = opts.df && r.leak_value ? `${r.defect} (${r.leak_value})` : r.defect;
    const vals: (string | number)[] = [i + 1, numOrText(r.ship_no), tkNo(r.tank), numOrText(r.level), r.wall, r.welding, defect];
    if (opts.extra) vals.push(opts.extra(r));
    vals.forEach((v, k) => {
      const c = row.getCell(k + 1);
      c.value = v;
      c.font = FONT;
      c.border = BORDER;
      c.alignment = { horizontal: 'center', vertical: 'middle' };
      if (opts.highlight && k >= 2 && r.note) c.fill = YELLOW_FILL;
    });
    // 같은 호선이 이어지면 호선 칸을 합칩니다 (원본 양식과 동일)
    const next = rows[i + 1];
    if (!next || next.ship_no !== r.ship_no) {
      const end = 3 + i;
      if (end > start) ws.mergeCells(start, 2, end, 2);
      start = end + 1;
    }
  });
  return ws;
}

async function fetchImage(url: string): Promise<{ buffer: ArrayBuffer; ext: 'jpeg' | 'png'; w: number; h: number } | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    const bmp = await createImageBitmap(blob);
    const out = { buffer: await blob.arrayBuffer(), ext: (blob.type.includes('png') ? 'png' : 'jpeg') as 'jpeg' | 'png', w: bmp.width, h: bmp.height };
    bmp.close();
    return out;
  } catch {
    return null;
  }
}

async function renderMapPng(mapId: keyof typeof LEAK_MAPS, rows: LeakRecord[]): Promise<ArrayBuffer | null> {
  const map = LEAK_MAPS[mapId];
  const scale = 2;
  const img = new Image();
  img.src = `/leak/maps/${mapId}.svg`;
  try {
    await img.decode();
  } catch {
    return null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(map.width * scale);
  canvas.height = Math.round(map.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  for (const r of rows) {
    if (r.map_x === null || r.map_y === null) continue;
    const color = r.official ? '#E11D48' : '#F59E0B';
    ctx.fillStyle = color;
    ctx.fill(new Path2D(starPath(r.map_x, r.map_y, 9)));
    const label = `S${r.ship_no}${r.official ? '' : ' 비공식'}`;
    ctx.font = 'bold 12px "Malgun Gothic", sans-serif';
    const w = ctx.measureText(label).width + 6;
    ctx.fillStyle = '#fff';
    ctx.fillRect(r.map_x + 9, r.map_y - 23, w, 15);
    ctx.strokeStyle = color;
    ctx.lineWidth = 0.8;
    ctx.setLineDash(r.official ? [] : [3, 2]);
    ctx.strokeRect(r.map_x + 9, r.map_y - 23, w, 15);
    ctx.fillStyle = color;
    ctx.fillText(label, r.map_x + 12, r.map_y - 11);
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  return blob ? blob.arrayBuffer() : null;
}

async function mapSheet(wb: ExcelJSType.Workbook, name: string, mapId: keyof typeof LEAK_MAPS, rows: LeakRecord[]) {
  const ws = wb.addWorksheet(name, {
    pageSetup: { paperSize: PAPER_A4, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 1, horizontalCentered: true, margins: MARGINS },
  });
  ws.mergeCells('A1:R2');
  const t = ws.getCell('A1');
  t.value = `LEAK POINT LOCATION (${name})`;
  t.font = { ...FONT, size: 20, bold: true };
  t.alignment = { horizontal: 'center', vertical: 'middle' };
  const png = await renderMapPng(mapId, rows);
  if (png) {
    const id = wb.addImage({ buffer: png, extension: 'png' });
    const map = LEAK_MAPS[mapId];
    const width = 1150;
    ws.addImage(id, { tl: { col: 0, row: 2.3 }, ext: { width, height: (width * map.height) / map.width } });
  }
}

// ── 사진 칸 크기 ──
// 칸 크기를 파일에 직접 지정하고, 사진의 시작과 끝을 셀 위치에 묶습니다(PC마다 칸 크기가 조금 달라도 칸 안에 유지).
// 너비 9는 exceljs가 기본값으로 보고 저장하지 않으므로 9.14를 씁니다.
const EMU = 9525; // 1px
const PHOTO_COL_WIDTH = 9.14;
const PHOTO_COL_PX = 64; // 엑셀 화면 너비 = 너비 값 × 7px
const PHOTO_ROW_PT = 16.5;
const PHOTO_ROW_PX = 22;
const PHOTO_COLS = 3;
const PHOTO_ROWS = 6;
const PHOTO_PAD = 3; // 테두리를 가리지 않도록 두는 여백(px)

// 사진 칸(3열 × 6행) 한가운데에 비율을 유지해 넣습니다. col, row는 칸 왼쪽 위 셀(0부터)
function placePhoto(ws: ExcelJSType.Worksheet, imageId: number, col: number, row: number, img: { w: number; h: number }) {
  const boxW = PHOTO_COL_PX * PHOTO_COLS;
  const boxH = PHOTO_ROW_PX * PHOTO_ROWS;
  const k = Math.min((boxW - PHOTO_PAD * 2) / img.w, (boxH - PHOTO_PAD * 2) / img.h);
  const w = img.w * k;
  const h = img.h * k;
  const left = (boxW - w) / 2;
  const top = (boxH - h) / 2;
  // exceljs의 소수 위치(col: 1.5 등)는 실제 칸 크기와 맞지 않아, 셀 번호와 셀 안 거리(EMU)를 직접 지정합니다.
  const anchor = (x: number, y: number) => ({
    nativeCol: col + Math.floor(x / PHOTO_COL_PX),
    nativeColOff: Math.round((x % PHOTO_COL_PX) * EMU),
    nativeRow: row + Math.floor(y / PHOTO_ROW_PX),
    nativeRowOff: Math.round((y % PHOTO_ROW_PX) * EMU),
  });
  ws.addImage(imageId, {
    tl: anchor(left, top) as unknown as ExcelJSType.Anchor,
    br: anchor(left + w, top + h) as unknown as ExcelJSType.Anchor,
    editAs: 'oneCell',
  });
}

async function photoSheet(wb: ExcelJSType.Workbook, name: string, title: string, rows: LeakRecord[]) {
  // 한 줄(3묶음)의 너비는 약 712px, A4 세로의 인쇄 너비는 약 717px라 90%면 여유 있게 들어갑니다.
  // '한 페이지에 맞춤'을 쓰면 엑셀이 페이지 나누기를 무시해 사진이 두 장에 걸치므로 배율을 직접 지정합니다.
  const ws = wb.addWorksheet(name, {
    pageSetup: { paperSize: PAPER_A4, orientation: 'portrait', scale: 90, horizontalCentered: true, margins: MARGINS, printTitlesRow: '1:4' },
  });
  for (let g = 0; g < 3; g += 1) {
    const base = g * 5;
    ws.getColumn(base + 1).width = 6;
    [2, 3, 4].forEach((k) => (ws.getColumn(base + k).width = PHOTO_COL_WIDTH));
    if (g < 2) ws.getColumn(base + 5).width = 0.75;
  }
  ws.mergeCells('A1:N4');
  const t = ws.getCell('A1');
  t.value = title;
  t.font = { ...FONT, size: 24, bold: true };
  t.alignment = { horizontal: 'center', vertical: 'middle' };
  const labels: [number, string][] = [
    [1, '위치'],
    [7, '반응\n사진'],
    [13, '결함\n사진'],
  ];
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    const band = Math.floor(i / 3);
    const g = i % 3;
    const top = 5 + band * 20; // 머리글 1 + 사진 18 + 여백 1
    const c0 = g * 5 + 1;
    const head = [numOrText(r.ship_no), r.tank, wallText(r.wall), r.defect + (r.official ? '' : ' (비공식)')];
    head.forEach((v, k) => {
      const c = ws.getCell(top, c0 + k);
      c.value = v;
      c.font = FONT;
      c.border = BORDER;
      c.alignment = { horizontal: 'center', vertical: 'middle' };
    });
    for (let rr = top; rr <= top + 18; rr += 1) ws.getRow(rr).height = PHOTO_ROW_PT;
    ws.getRow(top + 19).height = 3;
    // 한 장에 두 줄(6건)씩 인쇄합니다.
    if (g === 0 && band % 2 === 1 && i + 3 < rows.length) ws.getRow(top + 19).addPageBreak();
    for (const [off, text] of labels) {
      ws.mergeCells(top + off, c0, top + off + 5, c0);
      ws.mergeCells(top + off, c0 + 1, top + off + 5, c0 + 3);
      const lc = ws.getCell(top + off, c0);
      lc.value = text;
      lc.font = FONT;
      lc.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      for (let rr = top + off; rr <= top + off + 5; rr += 1) {
        for (let cc = c0; cc <= c0 + 3; cc += 1) ws.getCell(rr, cc).border = BORDER;
      }
    }
    for (let s = 0; s < LEAK_SLOTS.length; s += 1) {
      const p = r.photos.find((ph) => ph.slot === LEAK_SLOTS[s]);
      if (!p) continue;
      const img = await fetchImage(leakPhotoUrl(p.path));
      if (!img) continue;
      const id = wb.addImage({ buffer: img.buffer, extension: img.ext });
      placePhoto(ws, id, c0, top + labels[s][0] - 1, img);
    }
  }
}

export async function downloadLeakExcel(records: LeakRecord[], kindOf: (shipNo: string) => LeakShipKind, onProgress?: (msg: string) => void) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const lng = records.filter((r) => r.tank !== 'DF');
  const df = records.filter((r) => r.tank === 'DF');
  const official = lng.filter((r) => r.official);
  const unofficial = lng.filter((r) => !r.official);

  onProgress?.('목록 정리 중…');
  listSheet(wb, 'LEAK 현황', official, {});
  listSheet(wb, 'LEAK 비공식현황', unofficial, { extraHeader: '비고', extra: (r) => r.note, highlight: true });
  if (df.length) listSheet(wb, 'DF LEAK 현황', df, { extraHeader: '구분', extra: (r) => SHIP_KIND_LABEL[kindOf(r.ship_no)], df: true });

  for (const tank of LEAK_TANKS) {
    const rows = records.filter((r) => r.tank === tank);
    if (!rows.length) continue;
    onProgress?.(`${tank} 도면·사진 넣는 중…`);
    await mapSheet(wb, tank, mapOfTank(tank), rows);
    const off = rows.filter((r) => r.official);
    if (off.length) await photoSheet(wb, `${tank} leak 사진`, `LEAK POINT LOCATION (${tank})`, off);
    const un = rows.filter((r) => !r.official);
    if (un.length) await photoSheet(wb, `${tank} 비공식 leak 사진`, `LEAK POINT LOCATION (${tank} 비공식)`, un);
  }

  onProgress?.('파일 만드는 중…');
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const d = new Date();
  a.href = url;
  a.download = `Leak 목록_${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}
