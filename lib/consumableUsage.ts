// 소모품 사용량 집계 (주별·월별·기간 합계) + Excel 시트 추가
// 사용 기록은 inventory_logs 의 type = '소모성 사용' 행입니다. (quantity는 양수, created_at은 사용 시각)
import type ExcelJS from 'exceljs';
import type { SupabaseClient } from '@supabase/supabase-js';

export type UsageGranularity = 'week' | 'month' | 'range';

export type UsageLog = {
  id: string | number;
  inventory_id: string | number | null;
  item_name: string | null;
  quantity: number | null;
  created_at: string;
  worker_name: string | null;
  memo: string | null;
  batch_id?: string | null;
};

type BatchItemRow = {
  batch_id: string;
  inventory_id: string | number | null;
  item_name: string | null;
  quantity: number | null;
  issued_by: string | null;
  memo: string | null;
  inventory_type: string | null;
};

// 직원 "가져가기"로 여러 개를 한 번에 쓰면 사용 기록은 "[소모성 사용] 장갑 외 2건" 한 줄만 남고
// 품목별 수량은 inventory_batch_items 에 따로 저장됩니다. 이름 앞의 표시는 떼어 냅니다.
const stripBatchPrefix = (name: string | null) =>
  String(name || '').replace(/^\[소모성 사용\]\s*/, '').trim() || null;

export type UsageItemInfo = { id: string | number; name?: string; item?: string; category?: string; unit?: string };

export type UsageBucket = { key: string; label: string };

export type UsageRow = {
  key: string;
  category: string;
  name: string;
  unit: string;
  byBucket: Record<string, number>;
  total: number;
  count: number;
};

export type UsageDetail = {
  date: string; // YYYY-MM-DD HH:mm (한국 시간)
  category: string;
  name: string;
  quantity: number;
  unit: string;
  worker: string;
  memo: string;
};

export type UsageReport = {
  granularity: UsageGranularity;
  start: string; // YYYY-MM-DD
  end: string; // YYYY-MM-DD (포함)
  buckets: UsageBucket[];
  rows: UsageRow[];
  bucketTotals: Record<string, number>;
  grandTotal: number;
  details: UsageDetail[];
};

export const GRANULARITY_LABEL: Record<UsageGranularity, string> = { week: '주별', month: '월별', range: '기간 합계' };

// ── 한국 날짜 계산 ───────────────────────────────────────────
const kstDateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });
const kstTimeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false });

export const kstDate = (d: Date = new Date()) => kstDateFmt.format(d);

const toUtcDay = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
const fromUtcDay = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (ymd: string, days: number) => {
  const d = toUtcDay(ymd);
  d.setUTCDate(d.getUTCDate() + days);
  return fromUtcDay(d);
};
// 월요일 시작 주
const weekStart = (ymd: string) => {
  const d = toUtcDay(ymd);
  const offset = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - offset);
  return fromUtcDay(d);
};
const md = (ymd: string) => `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}`;

function bucketKeyOf(ymd: string, g: UsageGranularity) {
  if (g === 'month') return ymd.slice(0, 7);
  if (g === 'week') return weekStart(ymd);
  return 'range';
}

export function buildBuckets(start: string, end: string, g: UsageGranularity): UsageBucket[] {
  if (g === 'range') return [{ key: 'range', label: `${md(start)}~${md(end)}` }];
  const buckets: UsageBucket[] = [];
  if (g === 'month') {
    let [y, m] = start.slice(0, 7).split('-').map(Number);
    const [ey, em] = end.slice(0, 7).split('-').map(Number);
    while (y < ey || (y === ey && m <= em)) {
      buckets.push({ key: `${y}-${String(m).padStart(2, '0')}`, label: `${y}년 ${m}월` });
      m += 1;
      if (m > 12) { m = 1; y += 1; }
    }
    return buckets;
  }
  for (let ws = weekStart(start); ws <= end; ws = addDays(ws, 7)) {
    const from = ws < start ? start : ws;
    const toRaw = addDays(ws, 6);
    const to = toRaw > end ? end : toRaw;
    buckets.push({ key: ws, label: `${md(from)}~${md(to)}` });
  }
  return buckets;
}

// ── DB 조회 (1,000건씩 끝까지) ────────────────────────────────
// 실제 Supabase 와 로컬 시험용 클라이언트(lib/localSupabase) 모두 받습니다.
export async function fetchUsageLogs(client: unknown, start: string, end: string): Promise<UsageLog[]> {
  const supabase = client as SupabaseClient;
  const fromIso = new Date(`${start}T00:00:00+09:00`).toISOString();
  const toIso = new Date(`${addDays(end, 1)}T00:00:00+09:00`).toISOString();
  const pageSize = 1000;
  const all: UsageLog[] = [];
  for (let page = 0; page < 50; page += 1) {
    const query = supabase
      .from('inventory_logs')
      .select('id, inventory_id, item_name, quantity, created_at, worker_name, memo, batch_id')
      .eq('type', '소모성 사용')
      .gte('created_at', fromIso)
      .lt('created_at', toIso)
      .order('created_at', { ascending: true });
    // 로컬 시험용 클라이언트에는 range가 없어서 한 번에 받습니다.
    const paged = typeof (query as { range?: unknown }).range === 'function';
    const { data, error } = paged ? await query.range(page * pageSize, page * pageSize + pageSize - 1) : await query;
    if (error) throw error;
    all.push(...((data || []) as UsageLog[]));
    if (!paged || !data || data.length < pageSize) break;
  }
  return expandBatchLogs(supabase, all);
}

// 묶음 사용 기록을 품목별 기록으로 풀어서, 같은 품목이 한 줄로 합쳐지게 합니다.
async function expandBatchLogs(supabase: SupabaseClient, logs: UsageLog[]): Promise<UsageLog[]> {
  const batchLogs = logs.filter((l) => l.inventory_id == null && l.batch_id);
  if (batchLogs.length === 0) return logs;

  const ids = [...new Set(batchLogs.map((l) => String(l.batch_id)))];
  const itemsByBatch = new Map<string, BatchItemRow[]>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase
      .from('inventory_batch_items')
      .select('batch_id, inventory_id, item_name, quantity, issued_by, memo, inventory_type')
      .in('batch_id', ids.slice(i, i + 200));
    if (error) throw error;
    for (const row of (data || []) as BatchItemRow[]) {
      if (row.inventory_type && row.inventory_type !== '소모성') continue;
      const key = String(row.batch_id);
      const list = itemsByBatch.get(key) || [];
      list.push(row);
      itemsByBatch.set(key, list);
    }
  }

  const out: UsageLog[] = [];
  for (const log of logs) {
    const batchItems = log.inventory_id == null && log.batch_id ? itemsByBatch.get(String(log.batch_id)) : undefined;
    if (!batchItems || batchItems.length === 0) {
      // 품목별 내역을 못 찾은 예전 묶음 기록은 그대로 두되 이름 앞 표시만 뗍니다.
      out.push(log.inventory_id == null ? { ...log, item_name: stripBatchPrefix(log.item_name) } : log);
      continue;
    }
    batchItems.forEach((bi, index) => {
      out.push({
        id: `${log.id}:${index}`,
        inventory_id: bi.inventory_id,
        item_name: bi.item_name,
        quantity: bi.quantity,
        created_at: log.created_at,
        worker_name: bi.issued_by || log.worker_name,
        // 묶음 메모 끝의 " / 총 n개"는 품목별 줄에선 의미가 없어 뺍니다.
        memo: bi.memo || String(log.memo || '').replace(/\s*\/\s*총\s*\d+개\s*$/, '') || null,
        batch_id: log.batch_id,
      });
    });
  }
  return out;
}

// ── 집계 ─────────────────────────────────────────────────────
export function buildUsageReport(
  logs: UsageLog[],
  items: UsageItemInfo[],
  opts: { start: string; end: string; granularity: UsageGranularity; category?: string }
): UsageReport {
  const itemById = new Map(items.map((it) => [String(it.id), it]));
  const buckets = buildBuckets(opts.start, opts.end, opts.granularity);
  const bucketKeys = new Set(buckets.map((b) => b.key));
  const rowsByKey = new Map<string, UsageRow>();
  const details: UsageDetail[] = [];
  const bucketTotals: Record<string, number> = Object.fromEntries(buckets.map((b) => [b.key, 0]));
  let grandTotal = 0;

  for (const log of logs) {
    const qty = Number(log.quantity || 0);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const at = new Date(log.created_at);
    const ymd = kstDate(at);
    if (ymd < opts.start || ymd > opts.end) continue;

    const info = log.inventory_id != null ? itemById.get(String(log.inventory_id)) : undefined;
    const category = String(info?.category || '').trim() || (info ? '기타' : '삭제된 품목');
    if (opts.category && opts.category !== '전체' && category !== opts.category) continue;
    const name = String(info?.name || info?.item || log.item_name || '이름 없음').trim();
    const unit = String(info?.unit || 'EA');

    const bucket = bucketKeyOf(ymd, opts.granularity);
    if (!bucketKeys.has(bucket)) continue;

    const rowKey = info ? `id:${info.id}` : `name:${name}`;
    let row = rowsByKey.get(rowKey);
    if (!row) {
      row = { key: rowKey, category, name, unit, byBucket: {}, total: 0, count: 0 };
      rowsByKey.set(rowKey, row);
    }
    row.byBucket[bucket] = (row.byBucket[bucket] || 0) + qty;
    row.total += qty;
    row.count += 1;
    bucketTotals[bucket] = (bucketTotals[bucket] || 0) + qty;
    grandTotal += qty;

    details.push({
      date: `${ymd} ${kstTimeFmt.format(at)}`,
      category,
      name,
      quantity: qty,
      unit,
      worker: String(log.worker_name || ''),
      memo: String(log.memo || ''),
    });
  }

  const rows = [...rowsByKey.values()].sort(
    (a, b) => a.category.localeCompare(b.category, 'ko-KR') || b.total - a.total || a.name.localeCompare(b.name, 'ko-KR')
  );
  return { granularity: opts.granularity, start: opts.start, end: opts.end, buckets, rows, bucketTotals, grandTotal, details };
}

// ── Excel 시트 추가 (기존 소모성 현황 파일에 덧붙임) ─────────────
export function addUsageSheets(workbook: ExcelJS.Workbook, report: UsageReport, sheetName: (raw: string) => string) {
  const thin = { style: 'thin' as const, color: { argb: 'FFB8BEC7' } };
  const border = { top: thin, bottom: thin, left: thin, right: thin };
  const center = { vertical: 'middle' as const, horizontal: 'center' as const, wrapText: true };
  const gray = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FFE7E9EC' } };
  const style = (cell: ExcelJS.Cell, bold = false, fill = false) => {
    cell.font = { name: '맑은 고딕', size: 9, bold };
    cell.alignment = center;
    cell.border = border;
    if (fill) cell.fill = gray;
  };
  const periodText = `${report.start} ~ ${report.end}`;

  // 1) 품목별 사용량 표
  const sheet = workbook.addWorksheet(sheetName(`소모성_사용량_${GRANULARITY_LABEL[report.granularity].replace(' ', '')}`));
  const headers = ['No.', '카테고리', '품목명', '단위', ...report.buckets.map((b) => b.label), '합계', '사용 횟수'];
  const colCount = headers.length;
  sheet.mergeCells(1, 1, 1, colCount);
  const title = sheet.getCell(1, 1);
  title.value = `소모성 사용량 (${GRANULARITY_LABEL[report.granularity]})`;
  title.font = { name: 'HY헤드라인M', size: 20 };
  title.alignment = center;
  title.border = border;
  sheet.getRow(1).height = 42;
  sheet.mergeCells(2, 1, 2, colCount);
  const sub = sheet.getCell(2, 1);
  sub.value = `조회 기간: ${periodText}`;
  sub.font = { name: '맑은 고딕', size: 10 };
  sub.alignment = { vertical: 'middle', horizontal: 'right' };
  sheet.getRow(2).height = 20;

  const headerRow = sheet.addRow(headers);
  headerRow.height = 24;
  headerRow.eachCell((cell) => { style(cell, true, true); cell.font = { name: '맑은 고딕', size: 10, bold: true }; });

  report.rows.forEach((r, i) => {
    const row = sheet.addRow([
      i + 1, r.category, r.name, r.unit,
      ...report.buckets.map((b) => r.byBucket[b.key] || 0),
      r.total, r.count,
    ]);
    row.height = 21;
    row.eachCell((cell, col) => style(cell, col === colCount - 1, col === 1));
  });

  const totalRow = sheet.addRow([
    '', '합계', '', '',
    ...report.buckets.map((b) => report.bucketTotals[b.key] || 0),
    report.grandTotal, report.details.length,
  ]);
  totalRow.height = 22;
  totalRow.eachCell((cell) => style(cell, true, true));
  sheet.mergeCells(totalRow.number, 2, totalRow.number, 4);

  if (report.rows.length === 0) {
    const empty = sheet.addRow(['해당 기간의 사용 기록이 없습니다.']);
    sheet.mergeCells(empty.number, 1, empty.number, colCount);
    style(sheet.getCell(empty.number, 1));
  }

  [6, 14, 26, 7, ...report.buckets.map(() => (report.granularity === 'week' ? 11 : 10)), 9, 9].forEach((w, i) => {
    sheet.getColumn(i + 1).width = w;
  });
  sheet.autoFilter = { from: { row: 3, column: 1 }, to: { row: Math.max(3, 3 + report.rows.length), column: colCount } };
  sheet.views = [{ state: 'frozen', ySplit: 3, xSplit: 3 }];

  // 2) 사용 내역 (한 줄 = 한 번 사용)
  const detail = workbook.addWorksheet(sheetName('소모성_사용내역'));
  const dHeaders = ['No.', '사용 일시', '카테고리', '품목명', '수량', '단위', '사용자', '사용처·메모'];
  detail.mergeCells(1, 1, 1, dHeaders.length);
  const dTitle = detail.getCell(1, 1);
  dTitle.value = `소모성 사용 내역 (${periodText})`;
  dTitle.font = { name: 'HY헤드라인M', size: 16 };
  dTitle.alignment = center;
  dTitle.border = border;
  detail.getRow(1).height = 36;
  const dh = detail.addRow(dHeaders);
  dh.height = 24;
  dh.eachCell((cell) => { style(cell, true, true); cell.font = { name: '맑은 고딕', size: 10, bold: true }; });
  report.details.forEach((d, i) => {
    const row = detail.addRow([i + 1, d.date, d.category, d.name, d.quantity, d.unit, d.worker, d.memo]);
    row.height = 20;
    row.eachCell((cell, col) => {
      style(cell, false, col === 1);
      if (col === 8) cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    });
  });
  [6, 17, 14, 26, 7, 7, 12, 36].forEach((w, i) => { detail.getColumn(i + 1).width = w; });
  detail.autoFilter = { from: { row: 2, column: 1 }, to: { row: Math.max(2, 2 + report.details.length), column: dHeaders.length } };
  detail.views = [{ state: 'frozen', ySplit: 2 }];
}
