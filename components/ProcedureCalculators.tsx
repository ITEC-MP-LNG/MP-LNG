'use client';

import { useMemo, useState } from 'react';
import { Calculator } from 'lucide-react';
import {
  analyzeRun,
  buildRunComparisonOpinion,
  CGAS_DRY_AIR,
  CGAS_NITROGEN,
  VDR_MAX_TABLE,
  fmt,
  gayLussac,
  normalizeVdr,
  vdrMaxFromCtc,
} from '@/lib/procedure-calc';

// 절차서 수식 계산기. AI·DB를 전혀 쓰지 않고 브라우저에서 바로 계산합니다.

const inputClass =
  'h-9 w-full rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-3 text-xs text-[#1F2937] outline-none focus:border-[#243B5A] focus:bg-white';
const labelClass = 'mb-1 block text-[11px] font-bold text-[#475569]';

function toNum(text: string): number {
  // 휴대폰 키보드의 '−'(유니코드 빼기 기호)도 음수로 읽습니다.
  const t = text.trim().replace(',', '.').replace(/[−–]/g, '-');
  return t === '' ? NaN : Number(t);
}

// allowNegative: 아이폰 숫자 키패드에는 '-' 키가 없어서, 입력칸 오른쪽에 [±] 버튼을 둡니다.
function Field({
  label,
  value,
  onChange,
  placeholder,
  allowNegative = false,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  allowNegative?: boolean;
}) {
  const toggleSign = () => {
    const t = value.trim().replace(/^[−–]/, '-');
    onChange(t.startsWith('-') ? t.slice(1) : `-${t}`);
  };
  return (
    <div>
      <label className={labelClass}>{label}</label>
      <div className="relative">
        <input
          type="text"
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className={`${inputClass} ${allowNegative ? 'pr-11' : ''}`}
        />
        {allowNegative && (
          <button
            type="button"
            onClick={toggleSign}
            aria-label={`${label} 부호 바꾸기 (음수/양수)`}
            className={`absolute right-1 top-1/2 h-7 w-9 -translate-y-1/2 rounded-md border text-sm font-bold ${
              value.trim().startsWith('-') ? 'border-[#243B5A] bg-[#243B5A] text-white' : 'border-[#E2E5E9] bg-white text-[#243B5A]'
            }`}
          >
            ±
          </button>
        )}
      </div>
    </div>
  );
}

function ResultRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-[#E2E5E9] py-1.5 text-xs last:border-b-0">
      <span className="text-[#475569]">{label}</span>
      <span className="text-right font-bold text-[#1F2937]">{value}</span>
    </div>
  );
}

// 앱 스타일 선택 버튼 (기본 select 메뉴 대신 사용)
function Segmented<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
}: {
  value: T;
  onChange: (v: T) => void;
  options: ReadonlyArray<readonly [T, string]>;
  ariaLabel: string;
}) {
  return (
    <div className="flex gap-1 rounded-lg bg-[#F5F6F8] p-1" role="radiogroup" aria-label={ariaLabel}>
      {options.map(([v, label]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={`min-w-0 flex-1 rounded-md px-1 py-1.5 text-[11px] font-bold transition-colors ${
            value === v ? 'bg-white text-[#243B5A] shadow-xs' : 'text-[#64748B] hover:text-[#243B5A]'
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

const signed = (n: number | null) =>
  n === null || !Number.isFinite(n) ? '-' : `${n > 0 ? '+' : ''}${n.toFixed(2)}`;

function GayLussacCard() {
  const [kind, setKind] = useState<'abs' | 'gauge'>('abs');
  const [unit, setUnit] = useState('mbar');
  const [p1, setP1] = useState('');
  const [p2, setP2] = useState('');
  const [atm1, setAtm1] = useState('');
  const [atm2, setAtm2] = useState('');
  const [t1, setT1] = useState('');
  const [t2, setT2] = useState('');

  const calc = useMemo(() => {
    let p1v = toNum(p1);
    let p2v = toNum(p2);
    if (kind === 'gauge') {
      const a1 = toNum(atm1);
      const a2 = atm2.trim() === '' ? a1 : toNum(atm2);
      p1v = p1v + a1;
      p2v = p2v + a2;
    }
    const result = gayLussac({
      p1: p1v,
      p2: Number.isFinite(p2v) ? p2v : null,
      t1c: toNum(t1),
      t2c: toNum(t2),
    });
    return { p1v, p2v, result };
  }, [kind, p1, p2, atm1, atm2, t1, t2]);

  const r = calc.result;

  return (
    <section className="space-y-3 rounded-xl border border-[#E2E5E9] bg-white p-3.5">
      <div>
        <h3 className="text-xs font-bold text-[#1F2937]">게이뤼삭 법칙 (온도에 의한 압력 변화)</h3>
        <p className="text-[11px] text-[#64748B]">부피 일정: P1/T1 = P2/T2 · 압력은 절대압력, 온도는 켈빈(°C + 273.15)</p>
      </div>

      <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#F5F6F8] p-1" role="group" aria-label="압력 종류">
        {([['abs', '절대압력 입력'], ['gauge', '게이지압력 입력']] as const).map(([v, label]) => (
          <button
            key={v}
            type="button"
            aria-pressed={kind === v}
            onClick={() => setKind(v)}
            className={`rounded-md py-1.5 text-[11px] font-bold ${kind === v ? 'bg-white text-[#243B5A] shadow-sm' : 'text-[#64748B]'}`}
          >
            {label}
          </button>
        ))}
      </div>

      <div>
        <label className={labelClass}>압력 단위 (표시용, 단위 환산은 하지 않습니다)</label>
        <Segmented
          value={unit}
          onChange={setUnit}
          ariaLabel="압력 단위"
          options={[['mbar', 'mbar'], ['bar', 'bar'], ['kPa', 'kPa'], ['Pa', 'Pa']] as const}
        />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Field label={`초기 ${kind === 'abs' ? '절대압' : '게이지압'} (${unit})`} value={p1} onChange={setP1} allowNegative />
        <Field label={`최종 ${kind === 'abs' ? '절대압' : '게이지압'} (${unit}, 선택)`} value={p2} onChange={setP2} allowNegative />
        {kind === 'gauge' && (
          <>
            <Field label={`초기 대기압 (${unit})`} value={atm1} onChange={setAtm1} />
            <Field label={`최종 대기압 (${unit}, 비우면 초기와 같음)`} value={atm2} onChange={setAtm2} />
          </>
        )}
        <Field label="초기 온도 (°C)" value={t1} onChange={setT1} allowNegative />
        <Field label="최종 온도 (°C)" value={t2} onChange={setT2} allowNegative />
      </div>

      {r ? (
        <div className="rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-3 py-1.5">
          <ResultRow label="초기 / 최종 절대압" value={`${fmt(calc.p1v)} / ${Number.isFinite(calc.p2v) ? fmt(calc.p2v) : '-'} ${unit}`} />
          <ResultRow label="온도 변화만으로 생기는 압력 변화" value={`${signed(r.deltaPTemp)} ${unit}`} />
          <ResultRow label="온도만 반영한 예상 최종 절대압" value={`${fmt(r.expectedP2)} ${unit}`} />
          {r.deltaPActual !== null && (
            <>
              <ResultRow label="실제 압력 변화" value={`${signed(r.deltaPActual)} ${unit}`} />
              <ResultRow label="온도 영향을 제외한 압력 변화" value={`${signed(r.deltaPResidual)} ${unit}`} />
              <ResultRow label="초기 온도 기준 보정 최종 압력" value={`${fmt(r.correctedP2)} ${unit}`} />
            </>
          )}
        </div>
      ) : (
        <p className="text-[11px] text-[#64748B]">초기 압력과 두 온도를 입력하면 계산됩니다. (압력은 0보다 커야 하고 온도는 -273.15°C보다 높아야 합니다)</p>
      )}
    </section>
  );
}

function VdrCard() {
  const [vdrM, setVdrM] = useState('');
  const [vis, setVis] = useState('');
  const [asb, setAsb] = useState('');
  const [gas, setGas] = useState<'dry' | 'n2'>('dry');
  const [vdrNInput, setVdrNInput] = useState('');
  const [ctc, setCtc] = useState('');

  const cgas = gas === 'dry' ? CGAS_DRY_AIR : CGAS_NITROGEN;

  const calc = useMemo(() => {
    const direct = toNum(vdrNInput);
    const computed = normalizeVdr({ vdrM: toNum(vdrM), vis: toNum(vis), asb: toNum(asb), cgas });
    const vdrN = Number.isFinite(direct) ? direct : computed;
    const max = vdrMaxFromCtc(toNum(ctc));
    return { vdrN, max, directUsed: Number.isFinite(direct) };
  }, [vdrM, vis, asb, cgas, vdrNInput, ctc]);

  const hasN = Number.isFinite(calc.vdrN);
  const hasMax = Number.isFinite(calc.max);

  return (
    <section className="space-y-3 rounded-xl border border-[#E2E5E9] bg-white p-3.5">
      <div>
        <h3 className="text-xs font-bold text-[#1F2937]">VDR 정규화 및 VDR_max 비교</h3>
        <p className="text-[11px] text-[#64748B]">VDR_N = 42.18 × VDR_M × (V_IS / A_SB) × C_gas</p>
        <p className="text-[11px] text-[#64748B]">VDR_max = 60 − 40 / (1 + ((CTC − 0.7) × 4) / 40)</p>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="col-span-2">
          <label className={labelClass}>시험 가스 (C_gas)</label>
          <Segmented
            value={gas}
            onChange={setGas}
            ariaLabel="시험 가스"
            options={[['dry', '건조공기 (1)'], ['n2', '질소 (0.966)']] as const}
          />
        </div>
        <Field label="VDR_M 측정값 (mbar/h)" value={vdrM} onChange={setVdrM} />
        <Field label="V_IS 자유 체적 (m³)" value={vis} onChange={setVis} />
        <Field label="A_SB 2차 방벽 면적 (m²)" value={asb} onChange={setAsb} />
        <Field label="CTC" value={ctc} onChange={setCtc} />
        <Field label="VDR_N 직접 입력 (선택)" value={vdrNInput} onChange={setVdrNInput} />
      </div>

      {hasN || hasMax ? (
        <div className="rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-3 py-1.5">
          {hasN && <ResultRow label={calc.directUsed ? 'VDR_N (입력값)' : 'VDR_N (정규화)'} value={`${fmt(calc.vdrN)} mbar/h`} />}
          {hasMax && <ResultRow label="VDR_max" value={`${fmt(calc.max)} mbar/h`} />}
          {hasN && hasMax && (
            <ResultRow
              label="수치 비교 (참고)"
              value={`VDR_N ${calc.vdrN <= calc.max ? '≤' : '>'} VDR_max`}
            />
          )}
        </div>
      ) : (
        <p className="text-[11px] text-[#64748B]">VDR_M, V_IS, A_SB를 넣으면 VDR_N이, CTC를 넣으면 VDR_max가 계산됩니다.</p>
      )}
      {hasN && hasMax && (
        <p className="text-[10px] text-[#64748B]">수치 비교일 뿐이며, 합격 여부의 최종 판단은 절차서 기준에 따라 담당자가 합니다.</p>
      )}

      <details className="rounded-lg border border-[#E2E5E9] px-3 py-2 text-[11px] text-[#475569]">
        <summary className="cursor-pointer font-bold text-[#243B5A]">절차서 표 (CTC → VDR_max, 정수 반올림 값)</summary>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-center">
            <thead>
              <tr>
                <th className="border border-[#E2E5E9] bg-[#F5F6F8] px-2 py-1">CTC</th>
                {VDR_MAX_TABLE.map(([c]) => (
                  <th key={c} className="border border-[#E2E5E9] bg-[#F5F6F8] px-2 py-1">{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="border border-[#E2E5E9] px-2 py-1 font-bold">VDR_max</td>
                {VDR_MAX_TABLE.map(([c, v]) => (
                  <td key={c} className="border border-[#E2E5E9] px-2 py-1">{v}</td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
        <p className="mt-1">계산값은 위 표와 정수로 반올림하면 일치하며, 소수 둘째 자리까지 보여줍니다.</p>
      </details>
    </section>
  );
}


// ── 1·2회차 비교 의견 ─────────────────────────────────────
type RunFields = { label: string; ap1: string; ap2: string; g1: string; g2: string; t1: string; t2: string; hours: string };
const emptyRun = (label: string): RunFields => ({ label, ap1: '', ap2: '', g1: '', g2: '', t1: '', t2: '', hours: '' });

function RunInputs({ run, onChange, kind }: { run: RunFields; onChange: (r: RunFields) => void; kind: 'abs' | 'gauge' }) {
  const set = (key: keyof RunFields) => (v: string) => onChange({ ...run, [key]: v });
  return (
    <div className="space-y-2 rounded-lg border border-[#E2E5E9] p-2.5">
      <div>
        <label className={labelClass}>회차 이름</label>
        <input type="text" value={run.label} onChange={(e) => set('label')(e.target.value)} className={inputClass} />
      </div>
      <div className="grid grid-cols-2 gap-2">
        {kind === 'gauge' ? (
          <>
            <Field label="시작 A.P. (mbar)" value={run.ap1} onChange={set('ap1')} />
            <Field label="종료 A.P. (mbar)" value={run.ap2} onChange={set('ap2')} />
            <Field label="시작 GAUGE (mbar)" value={run.g1} onChange={set('g1')} placeholder="예: -530.6" allowNegative />
            <Field label="종료 GAUGE (mbar)" value={run.g2} onChange={set('g2')} allowNegative />
          </>
        ) : (
          <>
            <Field label="시작 절대압 (mbar)" value={run.ap1} onChange={set('ap1')} />
            <Field label="종료 절대압 (mbar)" value={run.ap2} onChange={set('ap2')} />
          </>
        )}
        <Field label="시작 온도 (°C)" value={run.t1} onChange={set('t1')} allowNegative />
        <Field label="종료 온도 (°C)" value={run.t2} onChange={set('t2')} allowNegative />
        <Field label="시험 시간 (h, 선택)" value={run.hours} onChange={set('hours')} placeholder="ΔP/hr 비교용" />
      </div>
    </div>
  );
}

function RunCompareCard() {
  const [kind, setKind] = useState<'abs' | 'gauge'>('gauge');
  const [runA, setRunA] = useState<RunFields>(emptyRun('1회차'));
  const [runB, setRunB] = useState<RunFields>(emptyRun('2회차'));
  const [copied, setCopied] = useState(false);

  const opinion = useMemo(() => {
    const toRun = (r: RunFields, fallback: string) => {
      const p1 = kind === 'gauge' ? toNum(r.ap1) + toNum(r.g1) : toNum(r.ap1);
      const p2 = kind === 'gauge' ? toNum(r.ap2) + toNum(r.g2) : toNum(r.ap2);
      const hours = toNum(r.hours);
      return analyzeRun({ label: r.label.trim() || fallback, p1Abs: p1, p2Abs: p2, t1c: toNum(r.t1), t2c: toNum(r.t2), hours: Number.isFinite(hours) ? hours : null });
    };
    const a = toRun(runA, '1회차');
    const b = toRun(runB, '2회차');
    return a && b ? buildRunComparisonOpinion(a, b, 'mbar') : null;
  }, [kind, runA, runB]);

  const copy = async () => {
    if (!opinion) return;
    try {
      await navigator.clipboard.writeText(opinion);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* 복사 실패 시 직접 선택해 복사 */ }
  };

  return (
    <section className="space-y-3 rounded-xl border border-[#E2E5E9] bg-white p-3.5">
      <div>
        <h3 className="text-xs font-bold text-[#1F2937]">1·2회차 비교 의견 (게이뤼삭 법칙)</h3>
        <p className="text-[11px] text-[#64748B]">두 회차의 온도 영향과 온도 영향을 제외한 압력 변화를 비교해 의견 문장을 만듭니다.</p>
      </div>
      <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#F5F6F8] p-1" role="group" aria-label="압력 입력 방식">
        {([['gauge', 'A.P. + GAUGE 입력'], ['abs', '절대압 입력']] as const).map(([v, label]) => (
          <button key={v} type="button" onClick={() => setKind(v)}
            className={`rounded-md py-1.5 text-[11px] font-bold ${kind === v ? 'bg-white text-[#243B5A] shadow-xs' : 'text-[#64748B]'}`}>
            {label}
          </button>
        ))}
      </div>
      <RunInputs run={runA} onChange={setRunA} kind={kind} />
      <RunInputs run={runB} onChange={setRunB} kind={kind} />
      {opinion ? (
        <div className="space-y-2">
          <div className="whitespace-pre-wrap rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] p-3 text-xs leading-relaxed text-[#1F2937]">{opinion}</div>
          <button type="button" onClick={copy} className="w-full rounded-lg border border-[#243B5A] bg-white py-2 text-xs font-bold text-[#243B5A] hover:bg-[#F3F6FA]">
            {copied ? '복사했습니다' : '의견 복사'}
          </button>
        </div>
      ) : (
        <p className="text-[11px] text-[#64748B]">두 회차의 시작·종료 압력과 온도를 모두 입력하면 의견이 만들어집니다. 시험 시간을 둘 다 넣으면 시간당 값(ΔP/hr)으로 비교합니다.</p>
      )}
    </section>
  );
}

export default function ProcedureCalculators() {
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-1.5 text-[11px] text-[#64748B]">
        <Calculator className="h-3.5 w-3.5 text-[#243B5A]" />
        <span>입력한 값으로 브라우저에서 바로 계산합니다. AI·DB 호출이 없습니다.</span>
      </div>
      <GayLussacCard />
      <RunCompareCard />
      <VdrCard />
    </div>
  );
}
