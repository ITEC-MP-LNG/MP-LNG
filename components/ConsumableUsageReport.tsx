'use client';

// 관리자용 소모품 사용량 조회 (주별·월별·기간 합계) + 소모성 현황 Excel에 사용량 시트를 붙여 내려받기
import { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import CalendarDatePicker from './CalendarDatePicker';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  type UsageGranularity,
  type UsageItemInfo,
  type UsageReport,
  GRANULARITY_LABEL,
  addDays,
  buildBuckets,
  buildUsageReport,
  fetchUsageLogs,
  kstDate,
} from '@/lib/consumableUsage';

type Props = {
  open: boolean;
  onClose: () => void;
  items: UsageItemInfo[];
  categories: string[];
  onDownload: (report: UsageReport) => Promise<void>;
};

const MAX_WEEK_COLUMNS = 26;

function presetRange(preset: 'thisMonth' | 'lastMonth' | 'last3Months' | 'thisYear' | 'last4Weeks') {
  const today = kstDate();
  const [y, m] = today.split('-').map(Number);
  const first = (yy: number, mm: number) => `${yy}-${String(mm).padStart(2, '0')}-01`;
  const lastDay = (yy: number, mm: number) => addDays(mm === 12 ? first(yy + 1, 1) : first(yy, mm + 1), -1);
  if (preset === 'thisMonth') return { start: first(y, m), end: today };
  if (preset === 'lastMonth') {
    const ly = m === 1 ? y - 1 : y;
    const lm = m === 1 ? 12 : m - 1;
    return { start: first(ly, lm), end: lastDay(ly, lm) };
  }
  if (preset === 'last3Months') {
    let sy = y;
    let sm = m - 2;
    if (sm <= 0) { sm += 12; sy -= 1; }
    return { start: first(sy, sm), end: today };
  }
  if (preset === 'last4Weeks') return { start: addDays(today, -27), end: today };
  return { start: `${y}-01-01`, end: today };
}

export default function ConsumableUsageReport({ open, onClose, items, categories, onDownload }: Props) {
  const initial = presetRange('last3Months');
  const [granularity, setGranularity] = useState<UsageGranularity>('month');
  const [start, setStart] = useState(initial.start);
  const [end, setEnd] = useState(initial.end);
  const [category, setCategory] = useState('전체');
  const [report, setReport] = useState<UsageReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [message, setMessage] = useState('');

  const weekCount = useMemo(
    () => (granularity === 'week' && start && end && start <= end ? buildBuckets(start, end, 'week').length : 0),
    [granularity, start, end]
  );

  if (!open) return null;

  const applyPreset = (p: Parameters<typeof presetRange>[0], g?: UsageGranularity) => {
    const r = presetRange(p);
    setStart(r.start);
    setEnd(r.end);
    if (g) setGranularity(g);
    setReport(null);
  };

  const validate = () => {
    if (!start || !end) return '시작일과 종료일을 입력해 주세요.';
    if (start > end) return '시작일이 종료일보다 늦습니다.';
    if (granularity === 'week' && weekCount > MAX_WEEK_COLUMNS) {
      return `주별 보기는 최대 ${MAX_WEEK_COLUMNS}주까지 가능합니다. 기간을 줄이거나 월별로 보세요.`;
    }
    return '';
  };

  const load = async (): Promise<UsageReport | null> => {
    const err = validate();
    if (err) { setMessage(err); return null; }
    setLoading(true);
    setMessage('');
    try {
      const logs = await fetchUsageLogs(supabase, start, end);
      const next = buildUsageReport(logs, items, { start, end, granularity, category });
      setReport(next);
      if (next.rows.length === 0) setMessage('해당 기간에 사용 기록이 없습니다.');
      return next;
    } catch (e) {
      console.error('소모품 사용량 조회 실패:', e);
      setMessage(`조회 실패: ${e instanceof Error ? e.message : '알 수 없는 오류'}`);
      return null;
    } finally {
      setLoading(false);
    }
  };

  const download = async () => {
    // 조건을 바꾼 뒤 조회를 안 눌렀어도 지금 조건으로 다시 집계해서 내려받습니다.
    const fresh =
      report && report.start === start && report.end === end && report.granularity === granularity ? report : await load();
    if (!fresh) return;
    setDownloading(true);
    try {
      await onDownload(fresh);
    } finally {
      setDownloading(false);
    }
  };

  // 자재 화면의 필터 버튼·팝업·달력과 같은 모양을 씁니다.
  const segBtn = (g: UsageGranularity) =>
    `flex-1 px-2.5 py-1.5 rounded-md border text-[11px] font-semibold transition ${
      granularity === g ? 'bg-[#243B5A] border-[#243B5A] text-white' : 'bg-white border-[#E2E5E9] text-[#64748B] hover:bg-[#F5F6F8]'
    }`;
  const chip = 'px-2.5 py-1.5 rounded-md border border-[#E2E5E9] bg-white text-[11px] font-semibold text-[#64748B] hover:bg-[#F5F6F8] transition';
  const dateInputClass = 'w-full px-2.5 py-2 bg-[#F5F6F8] border border-[#E2E5E9] rounded-md text-xs text-[#1F2937]';

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4" onClick={onClose}>
      <div
        className="bg-white rounded-xl border border-[#E2E5E9] max-w-4xl w-full shadow-2xl text-[#1F2937] max-h-[85vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="space-y-3 p-5 pb-3">
          <div className="flex justify-between items-center">
            <h3 className="text-sm font-bold">소모품 사용량</h3>
            <button type="button" onClick={onClose} aria-label="닫기"><X className="h-4 w-4" /></button>
          </div>
          <p className="text-[11px] text-[#64748B]">직원이 등록한 소모성 사용 기록을 주별·월별·기간으로 모아 봅니다. Excel로 내려받으면 소모성 현황 뒤에 사용량 시트가 붙습니다.</p>

          <div className="flex gap-1.5">
            {(['week', 'month', 'range'] as UsageGranularity[]).map((g) => (
              <button key={g} type="button" className={segBtn(g)} onClick={() => { setGranularity(g); setReport(null); }}>
                {GRANULARITY_LABEL[g]}
              </button>
            ))}
          </div>

          <div className="border border-[#E2E5E9] rounded-lg p-3 space-y-2 bg-[#F8FAFC]">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <CalendarDatePicker label="시작일" value={start} className={dateInputClass}
                onChange={(v) => { setStart(v); setReport(null); }} />
              <CalendarDatePicker label="종료일" value={end} className={dateInputClass}
                onChange={(v) => { setEnd(v); setReport(null); }} />
              <div className="space-y-1">
                <label className="block text-[11px] font-semibold text-[#1F2937]">카테고리</label>
                <Select value={category} onValueChange={(v) => { setCategory(v); setReport(null); }}>
                  <SelectTrigger aria-label="소모품 카테고리" className="h-9 w-full border-[#E2E5E9] bg-white text-xs text-[#1F2937]">
                    <SelectValue placeholder="전체" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="전체">전체</SelectItem>
                    {categories.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button type="button" className={chip} onClick={() => applyPreset('last4Weeks', 'week')}>최근 4주 (주별)</button>
              <button type="button" className={chip} onClick={() => applyPreset('thisMonth')}>이번 달</button>
              <button type="button" className={chip} onClick={() => applyPreset('lastMonth')}>지난 달</button>
              <button type="button" className={chip} onClick={() => applyPreset('last3Months', 'month')}>최근 3개월 (월별)</button>
              <button type="button" className={chip} onClick={() => applyPreset('thisYear', 'month')}>올해 (월별)</button>
              <button type="button" onClick={() => void load()} disabled={loading}
                className="ml-auto py-1.5 px-4 bg-[#243B5A] text-white hover:bg-[#1B2F49] text-xs font-semibold rounded-lg transition disabled:opacity-60">
                {loading ? '조회 중…' : '조회'}
              </button>
            </div>
            {granularity === 'week' && weekCount > MAX_WEEK_COLUMNS && (
              <p className="text-[11px] text-[#B45309]">주별은 최대 {MAX_WEEK_COLUMNS}주까지 볼 수 있습니다. (현재 {weekCount}주)</p>
            )}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-5 pb-3">
          {message && <p className="mb-2 text-xs text-[#64748B]">{message}</p>}
          {!report && !message && (
            <div className="rounded-lg border border-dashed border-[#E2E5E9] py-10 text-center text-xs text-[#94A3B8]">보기 단위와 기간을 고른 뒤 조회를 눌러 주세요.</div>
          )}
          {report && report.rows.length > 0 && (
            <>
              <p className="mb-2 text-[11px] text-[#64748B]">
                {report.start} ~ {report.end} · {GRANULARITY_LABEL[report.granularity]} · 사용 {report.details.length}건, 품목 {report.rows.length}개
              </p>
              <div className="overflow-x-auto rounded-lg border border-[#E2E5E9]">
                <table className="min-w-full border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#F8FAFC] text-[#243B5A]">
                      <th className="sticky left-0 z-10 border-b border-r border-[#E2E5E9] bg-[#F8FAFC] px-2.5 py-2 text-left font-semibold">품목</th>
                      {report.buckets.map((b) => (
                        <th key={b.key} className="whitespace-nowrap border-b border-r border-[#E2E5E9] px-2 py-2 text-center font-semibold">{b.label}</th>
                      ))}
                      <th className="border-b border-[#E2E5E9] px-2 py-2 text-center font-semibold">합계</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.map((r) => (
                      <tr key={r.key} className="text-[#1F2937] hover:bg-[#F8FAFC]">
                        <td className="sticky left-0 z-10 border-b border-r border-[#E2E5E9] bg-white px-2.5 py-1.5">
                          <div className="font-semibold">{r.name}</div>
                          <div className="text-[10px] text-[#94A3B8]">{r.category}</div>
                        </td>
                        {report.buckets.map((b) => (
                          <td key={b.key} className={`border-b border-r border-[#E2E5E9] px-2 py-1.5 text-center ${r.byBucket[b.key] ? '' : 'text-[#CBD5E1]'}`}>
                            {r.byBucket[b.key] || 0}
                          </td>
                        ))}
                        <td className="border-b border-[#E2E5E9] px-2 py-1.5 text-center font-bold text-[#243B5A]">
                          {r.total} <span className="text-[10px] font-normal text-[#94A3B8]">{r.unit}</span>
                        </td>
                      </tr>
                    ))}
                    <tr className="bg-[#F8FAFC] font-bold text-[#243B5A]">
                      <td className="sticky left-0 z-10 border-r border-[#E2E5E9] bg-[#F8FAFC] px-2.5 py-1.5">합계</td>
                      {report.buckets.map((b) => (
                        <td key={b.key} className="border-r border-[#E2E5E9] px-2 py-1.5 text-center">{report.bucketTotals[b.key] || 0}</td>
                      ))}
                      <td className="px-2 py-1.5 text-center">{report.grandTotal}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p className="mt-2 text-[10px] text-[#94A3B8]">맨 아래 합계는 단위가 다른 품목도 숫자만 더한 값입니다. 품목별 합계를 기준으로 보세요.</p>
            </>
          )}
        </div>

        <div className="flex space-x-2 border-t border-[#E2E5E9] p-5 pt-3">
          <button type="button" onClick={onClose}
            className="flex-1 py-2.5 px-4 bg-[#F5F6F8] text-[#1F2937] hover:bg-[#E2E5E9] text-xs font-semibold rounded-lg transition border border-[#E2E5E9]">
            닫기
          </button>
          <button type="button" onClick={() => void download()} disabled={loading || downloading}
            className="flex-[2] py-2.5 px-4 bg-[#243B5A] text-white hover:bg-[#1B2F49] text-xs font-semibold rounded-lg transition disabled:opacity-60">
            {downloading ? '만드는 중…' : '소모성 현황 + 사용량 Excel 내려받기'}
          </button>
        </div>
      </div>
    </div>
  );
}
