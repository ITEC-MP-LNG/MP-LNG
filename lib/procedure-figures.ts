// 절차서 그림(그래프·플로우차트 등) 보관/검색 공용 모듈
//  - 관리자가 올린 이미지(webp)를 질문 키워드로 찾아 그대로 보여줍니다. (AI 호출 없음)
//  - 목록은 서버 메모리에 보관해 질문마다 DB를 읽지 않습니다.
import type { SupabaseClient } from "@supabase/supabase-js";
import { PROCEDURE_DATA_TTL_MS } from "@/lib/procedure-cache";

export const FIGURE_BUCKET = "procedure-figures";

export type FigureRow = {
  id: string;
  title: string;
  caption: string | null;
  keywords: string[] | null;
  doc_code: string | null;
  page: number | null;
  image_path: string;
};

export type ClientFigure = {
  id: string;
  title: string;
  caption: string | null;
  keywords: string[];
  url: string;
  docCode: string | null;
  page: number | null;
};

// procedure-qa.mjs 의 buildMatchers() 결과와 같은 모양
export type FigureMatcher = { kw: string; weight: number; re: RegExp | null };

// ── 서버 메모리 캐시 (라우트마다 모듈이 따로 만들어져도 공유되도록 globalThis 사용) ──
type FigureCache = { rows: FigureRow[] | null; at: number };
const g = globalThis as unknown as { __procedureFigureCache?: FigureCache };
function cache(): FigureCache {
  if (!g.__procedureFigureCache) g.__procedureFigureCache = { rows: null, at: 0 };
  return g.__procedureFigureCache;
}

export function invalidateFigureCache() {
  const c = cache();
  c.rows = null;
  c.at = 0;
}

export async function getFigures(supabase: SupabaseClient): Promise<FigureRow[]> {
  const c = cache();
  if (c.rows && Date.now() - c.at < PROCEDURE_DATA_TTL_MS) return c.rows;

  const { data, error } = await supabase
    .from("procedure_figures")
    .select("id, title, caption, keywords, doc_code, page, image_path")
    .eq("is_active", true)
    .order("created_at", { ascending: true })
    .limit(500);

  if (error) {
    // 테이블이 아직 없어도 질의응답은 그대로 동작해야 합니다. 1분 뒤 다시 시도합니다.
    console.error("그림 목록 조회 실패(그림 기능 없이 진행):", error.message);
    c.rows = [];
    c.at = Date.now() - Math.max(0, PROCEDURE_DATA_TTL_MS - 60 * 1000);
    return c.rows;
  }

  c.rows = (data || []) as FigureRow[];
  c.at = Date.now();
  return c.rows;
}

export function toClientFigures(supabase: SupabaseClient, rows: FigureRow[]): ClientFigure[] {
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    caption: row.caption || null,
    keywords: Array.isArray(row.keywords) ? row.keywords : [],
    url: supabase.storage.from(FIGURE_BUCKET).getPublicUrl(row.image_path).data.publicUrl,
    docCode: row.doc_code || null,
    page: row.page ?? null,
  }));
}

// ── 질문이 "그림을 보여달라"는 요청인지 ──
const FIGURE_INTENT =
  /그래프|도표|그림|도면|곡선|차트|플로우|흐름도|순서도|다이어그램|graph|curve|chart|figure|diagram|flow\s*-?chart/i;

export function isFigureRequest(question: string) {
  return FIGURE_INTENT.test(String(question || ""));
}

// 그림 이름을 찾는 데 방해가 되는 요청 문구("보여줘", "그래프" 등)를 뺀 검색용 문장
const STRIP_WORDS =
  /보여\S*|보고\s*싶\S*|알려\S*|띄워\S*|출력\S*|찾아\S*|주세요|줘|줄래|그래프|도표|그림|도면|차트|플로우\s*차트|플로우|흐름도|순서도|다이어그램|graph|chart|figure|diagram|flow\s*-?chart/gi;

export function figureQueryText(question: string) {
  return String(question || "").replace(STRIP_WORDS, " ").replace(/\s+/g, " ").trim();
}

// ── 점수 계산 ──
const norm = (t: unknown) => String(t || "").toLowerCase().replace(/\s+/g, " ");

function countOf(text: string, m: FigureMatcher) {
  if (m.re) return (text.match(m.re) || []).length;
  return text.includes(m.kw) ? 1 : 0;
}

const MIN_SCORE_REQUESTED = 3.0; // "그래프 보여줘"처럼 그림을 직접 요청한 경우 (동의어 한 개만 맞는 정도는 제외)
const MIN_SCORE_ATTACH = 6.0;    // 일반 질문 답변 아래에 덧붙일 때는 더 확실히 맞을 때만
const IDF_FLOOR = 0.7;           // 등록된 그림이 적을 때도 점수가 너무 낮아지지 않게 보정

export function pickFigures(
  figures: FigureRow[],
  matchers: FigureMatcher[],
  opts: { intent: boolean; docCode?: string | null; max?: number }
): FigureRow[] {
  const wanted = String(opts.docCode || "").trim().toLowerCase();
  const pool = wanted
    ? figures.filter((f) => !f.doc_code || f.doc_code.toLowerCase() === wanted)
    : figures;
  if (pool.length === 0 || matchers.length === 0) return [];

  const texts = pool.map((f) => ({
    title: norm(f.title),
    all: norm([f.title, f.caption, ...(f.keywords || []), f.doc_code].filter(Boolean).join(" | ")),
  }));

  const N = pool.length;
  const hits = matchers.map((m) => texts.map((t) => countOf(t.all, m) > 0));
  const idf = hits.map((row) => {
    const df = row.filter(Boolean).length;
    return Math.max(IDF_FLOOR, Math.log(1 + (N - df + 0.5) / (df + 0.5)));
  });

  const scored = pool.map((figure, i) => {
    let score = 0;
    matchers.forEach((m, j) => {
      if (!hits[j][i]) return;
      score += m.weight * (1 + idf[j]);
      if (countOf(texts[i].title, m) > 0) score += m.weight * 0.5; // 제목에 있으면 가산
    });
    return { figure, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0]?.score || 0;
  const min = opts.intent ? MIN_SCORE_REQUESTED : MIN_SCORE_ATTACH;
  if (best < min) return [];

  return scored
    .filter((s) => s.score >= best * 0.6)
    .slice(0, opts.max ?? 3)
    .map((s) => s.figure);
}
