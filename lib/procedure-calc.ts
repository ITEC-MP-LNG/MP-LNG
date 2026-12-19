// 절차서 수식 계산 (AI가 계산하지 않고 코드가 계산합니다 → Supabase·Gemini 호출 없음)

// ── 절차서 수식 1: VDR 정규화 ─────────────────────────────
// VDR_N = 42.18 × VDR_M × (V_IS / A_SB) × C_gas
//  V_IS: IS 내 자유 체적(m³), A_SB: 2차 방벽 면적(m²)
//  42.18: 기준 탱크의 A_SB/V_IS 비
//  C_gas: 건조공기 1, 질소 0.966
export const REFERENCE_RATIO = 42.18;
export const CGAS_DRY_AIR = 1;
export const CGAS_NITROGEN = 0.966;

// ── 절차서 수식 2: VDRmax ────────────────────────────────
// VDR_N ≤ VDR_max = 60 − 40 / (1 + ((CTC − 0.7) × 4) / 40)
// 절차서 표(CTC → VDRmax, mbar/h). 표는 정수로 반올림된 값입니다.
export const VDR_MAX_TABLE: ReadonlyArray<readonly [number, number]> = [
  [0, 17],
  [0.7, 20],
  [5, 32],
  [10, 39],
  [20, 46],
  [30, 50],
  [40, 52],
  [50, 53],
];

export function vdrMaxFromCtc(ctc: number): number {
  if (!Number.isFinite(ctc)) return NaN;
  const denominator = 1 + ((ctc - 0.7) * 4) / 40;
  if (denominator <= 0) return NaN;
  return 60 - 40 / denominator;
}

export function normalizeVdr(input: {
  vdrM: number;
  vis: number;
  asb: number;
  cgas: number;
}): number {
  const { vdrM, vis, asb, cgas } = input;
  if (![vdrM, vis, asb, cgas].every(Number.isFinite) || vis <= 0 || asb <= 0) return NaN;
  return REFERENCE_RATIO * vdrM * (vis / asb) * cgas;
}

// ── 게이뤼삭 법칙 (부피 일정): P1/T1 = P2/T2 ─────────────────
// P는 절대압력, T는 켈빈(K = °C + 273.15)
export const toKelvin = (celsius: number) => celsius + 273.15;

export type GayLussacInput = {
  p1: number; // 초기 절대압
  t1c: number; // 초기 온도 °C
  t2c: number; // 최종 온도 °C
  p2?: number | null; // 최종 절대압(선택)
};

export type GayLussacResult = {
  t1K: number;
  t2K: number;
  expectedP2: number; // 온도 변화만 반영한 예상 최종 절대압
  deltaPTemp: number; // 온도 변화만으로 생기는 압력 변화
  deltaPActual: number | null; // 실제 압력 변화
  deltaPResidual: number | null; // 온도 영향을 제외한 압력 변화
  correctedP2: number | null; // 초기 온도 기준으로 보정한 최종 압력
};

export function gayLussac(input: GayLussacInput): GayLussacResult | null {
  const { p1, t1c, t2c } = input;
  if (![p1, t1c, t2c].every(Number.isFinite)) return null;
  const t1K = toKelvin(t1c);
  const t2K = toKelvin(t2c);
  if (t1K <= 0 || t2K <= 0 || p1 <= 0) return null;

  const expectedP2 = (p1 * t2K) / t1K;
  const hasP2 = typeof input.p2 === "number" && Number.isFinite(input.p2);
  const p2 = hasP2 ? (input.p2 as number) : null;

  return {
    t1K,
    t2K,
    expectedP2,
    deltaPTemp: expectedP2 - p1,
    deltaPActual: p2 === null ? null : p2 - p1,
    deltaPResidual: p2 === null ? null : p2 - expectedP2,
    correctedP2: p2 === null ? null : (p2 * t1K) / t2K,
  };
}

export function fmt(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "-";
  return value.toFixed(digits);
}

const signed = (value: number | null | undefined, digits = 2) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? "-"
    : `${value > 0 ? "+" : ""}${value.toFixed(digits)}`;

// ── 자연어 질문용 답변 문장 (코드가 계산한 값만 사용) ─────────────
export function formatGayLussacAnswer(
  input: GayLussacInput,
  result: GayLussacResult,
  unit: string,
  note = ""
): string {
  const lines = [
    "게이뤼삭 법칙(부피 일정, P1/T1 = P2/T2, T는 켈빈, P는 절대압력)으로 계산했습니다.",
    "",
    "입력값 확인",
    `- 초기: 절대압 ${fmt(input.p1)} ${unit}, ${fmt(input.t1c)} °C (${fmt(result.t1K)} K)`,
    `- 최종: ${
      input.p2 === null || input.p2 === undefined ? "압력 미입력" : `절대압 ${fmt(input.p2)} ${unit}`
    }, ${fmt(input.t2c)} °C (${fmt(result.t2K)} K)`,
    "",
    "결과",
    `- 온도 변화만으로 생기는 압력 변화: ${signed(result.deltaPTemp)} ${unit} (온도만 반영한 예상 최종 절대압 ${fmt(result.expectedP2)} ${unit})`,
  ];
  if (result.deltaPActual !== null) {
    lines.push(`- 실제 압력 변화: ${signed(result.deltaPActual)} ${unit}`);
    lines.push(`- 온도 영향을 제외한 압력 변화: ${signed(result.deltaPResidual)} ${unit}`);
    lines.push(`- 초기 온도 기준으로 보정한 최종 압력: ${fmt(result.correctedP2)} ${unit}`);
  }
  if (note) lines.push("", note);
  lines.push("", "※ 계산은 AI가 아니라 코드가 수행했습니다. 위 입력값이 질문과 같은지 확인하세요.");
  return lines.join("\n");
}

export function formatVdrAnswer(data: {
  vdrM?: number | null;
  vis?: number | null;
  asb?: number | null;
  gasLabel?: string;
  cgas?: number | null;
  vdrN?: number | null;
  vdrNGiven?: boolean;
  ctc?: number | null;
  vdrMax?: number | null;
  missing: string[];
}): string {
  const lines: string[] = ["절차서 수식으로 계산했습니다."];

  if (data.vdrN !== null && data.vdrN !== undefined && !data.vdrNGiven) {
    lines.push(
      "",
      "VDR_N = 42.18 × VDR_M × (V_IS / A_SB) × C_gas",
      `- VDR_M ${fmt(data.vdrM)} mbar/h, V_IS ${fmt(data.vis)} m³, A_SB ${fmt(data.asb)} m², C_gas ${fmt(
        data.cgas,
        3
      )}${data.gasLabel ? ` (${data.gasLabel})` : ""}`,
      `- 결과: VDR_N = ${fmt(data.vdrN)} mbar/h`
    );
  } else if (data.vdrN !== null && data.vdrN !== undefined) {
    lines.push("", `입력한 VDR_N = ${fmt(data.vdrN)} mbar/h`);
  }

  if (data.vdrMax !== null && data.vdrMax !== undefined) {
    lines.push(
      "",
      "VDR_max = 60 − 40 / (1 + ((CTC − 0.7) × 4) / 40)",
      `- CTC ${fmt(data.ctc)} → VDR_max = ${fmt(data.vdrMax)} mbar/h (절차서 표는 정수로 반올림된 값)`
    );
  }

  if (
    data.vdrN !== null &&
    data.vdrN !== undefined &&
    data.vdrMax !== null &&
    data.vdrMax !== undefined
  ) {
    lines.push(
      "",
      `비교: VDR_N ${fmt(data.vdrN)} ${data.vdrN <= data.vdrMax ? "≤" : ">"} VDR_max ${fmt(data.vdrMax)} (수치 비교입니다. 최종 판단은 담당자가 절차서 기준으로 하세요.)`
    );
  }

  if (data.missing.length > 0) {
    lines.push("", `추가로 필요한 값: ${data.missing.join(", ")}`);
  }

  lines.push("", "※ 계산은 AI가 아니라 코드가 수행했습니다. 입력값이 질문과 같은지 확인하세요.");
  return lines.join("\n");
}

// ── 1·2회차 비교 의견 (게이뤼삭 법칙 기반, 코드가 규칙으로 작성) ─────────────
// 온도 변화로 생기는 압력 영향 = 시작 절대압 × ΔT / (273.15 + 시작 온도)
// 측정 압력 변화 중 온도 영향 비율과, 온도 영향을 제외한 압력 변화를 회차끼리 비교합니다.

// 문구 판단 기준 (참고용 규칙, 필요하면 여기 숫자만 바꾸세요)
export const RUN_COMPARE_RULES = {
  smallShare: 10, // 온도 영향이 측정 변화의 이 % 이하면 "미미"
  largeShare: 50, // 이 % 초과면 "대부분 온도로 설명"
  similarAbs: 0.5, // 회차 간 차이가 이 값(mbar 또는 mbar/h) 이하면 "비슷"
  similarRel: 10, // 또는 1회차 값 대비 이 % 이하면 "비슷"
};

export type RunInput = {
  label: string;
  p1Abs: number; // 시작 절대압
  p2Abs: number; // 종료 절대압
  t1c: number; // 시작 온도 °C
  t2c: number; // 종료 온도 °C
  hours?: number | null; // 시험 시간(h, 선택)
};

export type RunAnalysis = {
  label: string;
  p1Abs: number;
  p2Abs: number;
  dT: number;
  dPTemp: number; // 온도 영향
  dPActual: number; // 측정 절대압 변화
  dPResidual: number; // 온도 영향을 제외한 변화
  tempShare: number | null; // |온도 영향| / |측정 변화| × 100
  hours: number | null;
  ratePerHour: number | null; // 측정 변화 / h (SBTT ΔP/hr)
  residualPerHour: number | null;
};

export function analyzeRun(run: RunInput): RunAnalysis | null {
  const r = gayLussac({ p1: run.p1Abs, p2: run.p2Abs, t1c: run.t1c, t2c: run.t2c });
  if (!r || r.deltaPActual === null || r.deltaPResidual === null) return null;
  const hours = typeof run.hours === "number" && Number.isFinite(run.hours) && run.hours > 0 ? run.hours : null;
  const share = Math.abs(r.deltaPActual) >= 0.01 ? (Math.abs(r.deltaPTemp) / Math.abs(r.deltaPActual)) * 100 : null;
  return {
    label: run.label,
    p1Abs: run.p1Abs,
    p2Abs: run.p2Abs,
    dT: run.t2c - run.t1c,
    dPTemp: r.deltaPTemp,
    dPActual: r.deltaPActual,
    dPResidual: r.deltaPResidual,
    tempShare: share,
    hours,
    ratePerHour: hours ? r.deltaPActual / hours : null,
    residualPerHour: hours ? r.deltaPResidual / hours : null,
  };
}

function shareWord(share: number | null): string {
  if (share === null) return "측정 압력 변화가 거의 없어 온도 영향 비율은 계산하지 않았다.";
  if (share <= RUN_COMPARE_RULES.smallShare) return "온도 영향은 미미하다.";
  if (share <= RUN_COMPARE_RULES.largeShare) return "온도 영향이 일부 포함되어 있다.";
  return "압력 변화의 대부분이 온도 변화로 설명된다.";
}

function runSentence(a: RunAnalysis, unit: string): string {
  const opposite = Math.abs(a.dPTemp) >= 0.01 && Math.abs(a.dPActual) >= 0.01 && Math.sign(a.dPTemp) !== Math.sign(a.dPActual);
  const parts = [
    `${a.label}: 온도 변화 ${signed(a.dT, 1)}℃에 의한 압력 영향은 ${signed(a.dPTemp)} ${unit}이며, 측정된 절대압 변화 ${signed(a.dPActual)} ${unit}`,
  ];
  if (a.tempShare === null) parts[0] += `이다. ${shareWord(null)}`;
  else if (opposite) parts[0] += `의 약 ${a.tempShare.toFixed(1)}% 크기로, 압력 변화와 반대 방향이다.${a.tempShare <= RUN_COMPARE_RULES.smallShare ? ' 온도 영향은 미미하다.' : ''}`;
  else parts[0] += ` 중 약 ${a.tempShare.toFixed(1)}%에 해당한다. ${shareWord(a.tempShare)}`;
  // 온도가 반대 방향으로 작용한 경우
  if (opposite) {
    parts.push(
      `온도는 압력을 ${a.dPTemp < 0 ? "낮추는" : "높이는"} 방향으로 작용했으므로, 온도 영향을 제외한 압력 변화는 ${signed(a.dPResidual)} ${unit}로 측정값보다 ${Math.abs(a.dPResidual) > Math.abs(a.dPActual) ? "크다" : "작다"}.`
    );
  } else {
    parts.push(`온도 영향을 제외한 압력 변화는 ${signed(a.dPResidual)} ${unit}이다.`);
  }
  if (a.ratePerHour !== null) {
    parts.push(`(시험 ${fmt(a.hours, 1)}h 기준 ΔP/hr ${fmt(a.ratePerHour)} ${unit}/h, 온도 보정 후 ${fmt(a.residualPerHour)} ${unit}/h)`);
  }
  return parts.join(" ");
}

export function buildRunComparisonOpinion(a: RunAnalysis, b: RunAnalysis, unit = "mbar"): string {
  const R = RUN_COMPARE_RULES;
  const lines: string[] = [runSentence(a, unit), runSentence(b, unit), ""];

  // 온도 범위 요약
  const dTs = [a.dT, b.dT];
  const dPs = [a.dPTemp, b.dPTemp];
  lines.push(
    `두 회차의 온도 변화는 ${signed(Math.min(...dTs), 1)}~${signed(Math.max(...dTs), 1)}℃로, 압력 변화에 미치는 영향은 ${signed(Math.min(...dPs))}~${signed(Math.max(...dPs))} ${unit}로 볼 수 있다.`
  );

  // 회차 간 비교: 두 회차 모두 시험 시간이 있으면 시간당 값으로 비교
  const perHour = a.residualPerHour !== null && b.residualPerHour !== null;
  const va = perHour ? (a.residualPerHour as number) : a.dPResidual;
  const vb = perHour ? (b.residualPerHour as number) : b.dPResidual;
  const u = perHour ? `${unit}/h` : unit;
  const name = perHour ? "온도 영향을 제외한 시간당 압력 변화" : "온도 영향을 제외한 압력 변화";
  const diff = vb - va;
  const rel = Math.abs(va) >= 0.01 ? (diff / Math.abs(va)) * 100 : null;
  const similar = Math.abs(diff) <= R.similarAbs || (rel !== null && Math.abs(rel) <= R.similarRel);
  if (similar) {
    lines.push(`${name}는 ${a.label} ${signed(va)} ${u}, ${b.label} ${signed(vb)} ${u}로 두 회차가 비슷한 수준이다.`);
  } else {
    lines.push(
      `${name}는 ${a.label} ${signed(va)} ${u}에서 ${b.label} ${signed(vb)} ${u}로 ${signed(diff)} ${u}${rel !== null ? `(${signed(rel, 0)}%)` : ""} ${diff > 0 ? "증가" : "감소"}했다.`
    );
  }
  if (!perHour && (a.hours === null) !== (b.hours === null)) {
    lines.push("※ 한 회차에만 시험 시간이 입력되어 전체 변화량으로 비교했다. 시험 시간이 다르면 두 회차 모두 시간을 입력해 시간당 값으로 비교하는 것이 정확하다.");
  }

  // 결론
  const shares = [a.tempShare, b.tempShare];
  const isOpposite = (x: RunAnalysis) =>
    Math.abs(x.dPTemp) >= 0.01 && Math.abs(x.dPActual) >= 0.01 && Math.sign(x.dPTemp) !== Math.sign(x.dPActual);
  if (isOpposite(a) && isOpposite(b)) {
    lines.push(
      `두 회차 모두 온도는 압력을 ${a.dPTemp < 0 ? "낮추는" : "높이는"} 방향으로 작용했으므로, 관측된 압력 ${a.dPActual > 0 ? "상승" : "하강"}은 온도 변화로 설명되지 않는다. 온도 외 요인을 확인할 필요가 있다.`
    );
  } else if (shares.every((s) => s !== null && s <= R.smallShare)) {
    lines.push(
      similar
        ? "두 회차 모두 온도 영향이 작고 결과도 비슷하여, 측정 조건이 일관된 것으로 볼 수 있다."
        : "두 회차 모두 온도 영향이 작으므로, 회차 간 압력 변화 차이는 온도 외 요인(2차 방벽 상태, 측정 조건 등)에 의한 것으로 판단된다."
    );
  } else if (shares.some((s) => s !== null && s > R.largeShare)) {
    lines.push("온도 영향이 큰 회차가 있으므로, 회차 간 비교는 측정값보다 온도 영향을 제외한 값으로 하는 것이 적절하다.");
  } else {
    lines.push("온도 영향이 일부 포함되어 있으므로, 회차 간 비교 시 온도 영향을 제외한 값을 함께 확인하는 것이 좋다.");
  }

  lines.push("", "※ 부피 일정을 가정한 게이뤼삭 법칙 계산이며 참고용이다. 최종 판단은 절차서 기준에 따라 담당자가 한다.");
  return lines.join("\n");
}
