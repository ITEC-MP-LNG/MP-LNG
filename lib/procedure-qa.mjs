import { createClient } from "@supabase/supabase-js";
import { GoogleGenAI } from "@google/genai";
import {
  getProcedureCache,
  PROCEDURE_DATA_TTL_MS,
  PROCEDURE_ANSWER_TTL_MS,
  PROCEDURE_ANSWER_MAX,
} from "@/lib/procedure-cache";
import {
  CGAS_DRY_AIR,
  CGAS_NITROGEN,
  formatGayLussacAnswer,
  formatVdrAnswer,
  gayLussac,
  normalizeVdr,
  vdrMaxFromCtc,
} from "@/lib/procedure-calc";
import {
  getFigures,
  isFigureRequest,
  figureQueryText,
  pickFigures,
  toClientFigures,
} from "@/lib/procedure-figures";

// 기본 동의어·약어 사전 (한글 질문 → 영어 절차서 검색용). 추가분은 DB(procedure_synonyms)에서 불러옵니다.
const DEFAULT_SYNONYM_GROUPS = [
  ["누설", "리크", "기밀", "leak", "tightness", "he", "helium", "헬륨", "ammonia", "암모니아"],
  ["압력", "가압", "감압", "압력강하", "pressure", "mbar", "bar", "pa", "gauge"],
  ["허용", "기준", "합격", "판정", "제한", "acceptance", "criteria", "limit", "max", "min"],
  ["대기", "유지", "안정화", "시간", "hold", "stabilization", "time", "min", "sec"],
  ["초음파", "ut", "ultrasonic", "탐상"],
  ["침투", "염료침투", "침투시간", "현상시간", "pt", "dpt", "penetrant", "liquid penetrant"],
  ["진공", "vacuum", "decay"],
  ["온도", "외기", "기온", "temperature", "temp", "°c", "c"],
  ["주의", "경고", "중단", "조치", "caution", "warning", "stop", "reject"],
];

const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const TOP_K = 4; // "원문만 보기" 기본 발췌 수
const MAX_QUESTION_LENGTH = 500;
const NOT_FOUND_ANSWER = "제공된 절차서 조각에 명시되지 않은 내용입니다.";

let supabaseSingleton = null;
let aiSingleton = null;

function getSupabase() {
  if (supabaseSingleton) return supabaseSingleton;
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error("서버 환경변수(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)가 누락되었습니다.");
  }
  supabaseSingleton = createClient(supabaseUrl, serviceRoleKey);
  return supabaseSingleton;
}

function getAi() {
  if (aiSingleton) return aiSingleton;
  const geminiApiKey = process.env.GEMINI_API_KEY;
  if (!geminiApiKey) {
    throw new Error("서버 환경변수(GEMINI_API_KEY)가 누락되었습니다.");
  }
  aiSingleton = new GoogleGenAI({ apiKey: geminiApiKey });
  return aiSingleton;
}

// 활성 절차서 조각 전체를 서버 메모리에 보관합니다. (질문마다 DB를 읽지 않음)
// Supabase는 한 번에 최대 1000행만 돌려주므로 나누어 읽습니다.
async function getActiveChunks(supabase) {
  const cache = getProcedureCache();
  if (cache.chunks && Date.now() - cache.chunksAt < PROCEDURE_DATA_TTL_MS) {
    return cache.chunks;
  }

  const rows = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("procedure_chunks")
      .select("id, doc_code, doc_title, chunk_code, content")
      .eq("is_active", true)
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);

    if (error) {
      throw new Error(`DB 조회 실패: ${error.message}`);
    }
    rows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }

  cache.chunks = rows;
  cache.chunksAt = Date.now();
  return rows;
}

// 기본 사전 + DB 동의어. 역시 서버 메모리에 보관합니다.
async function getSynonymGroups(supabase) {
  const cache = getProcedureCache();
  if (cache.synonyms && Date.now() - cache.synonymsAt < PROCEDURE_DATA_TTL_MS) {
    return cache.synonyms;
  }

  const groups = [...DEFAULT_SYNONYM_GROUPS];
  let failed = false;

  try {
    const { data, error } = await supabase
      .from("procedure_synonyms")
      .select("terms")
      .eq("is_active", true);

    if (error) {
      failed = true;
      console.error("동의어 조회 실패(기본 사전만 사용):", error.message);
    } else if (Array.isArray(data)) {
      for (const row of data) {
        if (Array.isArray(row.terms)) {
          const cleaned = row.terms.map((t) => String(t || "").trim()).filter(Boolean);
          if (cleaned.length >= 2) groups.push(cleaned);
        }
      }
    }
  } catch (err) {
    failed = true;
    console.error("동의어 조회 예외(기본 사전만 사용):", err?.message || err);
  }

  cache.synonyms = groups;
  // 실패했다면 1분 뒤 다시 시도 (실패 상태에서 매 질문마다 DB를 두드리지 않도록)
  cache.synonymsAt = failed ? Date.now() - (PROCEDURE_DATA_TTL_MS - 60 * 1000) : Date.now();
  return groups;
}


function expandKeywords(question, synonymGroups) {
  const lowerQuestion = String(question || "").toLowerCase();

  const baseWords = lowerQuestion
    .replace(/[^\p{L}\p{N}\s./-]/gu, " ")
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 1);

  // 실제 질문에서 나온 단어만 동의어 그룹 활성화에 사용합니다.
  const originalTerms = new Set(baseWords);
  const expanded = new Set(baseWords);

  for (const group of synonymGroups) {
    const lowerGroup = group
      .map((item) => String(item || "").toLowerCase().trim())
      .filter(Boolean);

    if (lowerGroup.length < 2) continue;

    // 앞에서 추가된 동의어가 다른 그룹을 연쇄적으로 활성화하지 않게 합니다.
    const matchedInGroup = lowerGroup.some((term) =>
      termInQuestion(lowerQuestion, term)
    );

    if (matchedInGroup) {
      for (const term of lowerGroup) {
        expanded.add(term);
      }
    }
  }

  return [...expanded];
}


function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function countOccurrences(haystack, needle) {
  if (!haystack || !needle) return 0;
  let count = 0;
  let idx = haystack.indexOf(needle);
  while (idx !== -1) {
    count += 1;
    idx = haystack.indexOf(needle, idx + needle.length);
  }
  return count;
}
// ── 검색 점수 (BM25) ───────────────────────────────────────────
// 예전 방식은 "단어가 몇 번 나오나"만 세어서, pressure·time처럼 어디에나 나오는 단어가 많은
// 긴 조각이 이기고 정작 답이 있는 조각은 점수 미달로 빠지는 문제가 있었습니다.
// BM25는 드문 단어(예: stabilization, acceptance)에 더 높은 점수를 주고 조각 길이를 보정합니다.

// 한국어 조사·어미를 떼어 "압력은" → "압력"처럼 본문과 맞춰 봅니다.
const KO_SUFFIXES = [
  "에서는", "으로는", "이라는", "에서의", "인가요", "입니까", "합니까", "하나요", "되나요", "인지요",
  "에서", "에는", "으로", "부터", "까지", "에게", "보다", "처럼", "이란", "라는", "인가", "인지", "해야", "하는",
  "은", "는", "이", "가", "을", "를", "에", "의", "로", "와", "과", "도", "만", "요",
];
const HANGUL = /[가-힣]/;

function stripKoreanSuffix(word) {
  if (!HANGUL.test(word)) return null;
  for (const suffix of KO_SUFFIXES) {
    if (word.length > suffix.length + 1 && word.endsWith(suffix)) {
      return word.slice(0, -suffix.length);
    }
  }
  return null;
}

const EN_STOPWORDS = new Set([
  "the", "a", "an", "of", "to", "in", "on", "for", "and", "or", "is", "are", "be", "by", "with",
  "what", "which", "how", "when", "shall", "should", "must", "test", "procedure",
]);

// 'he', 'pa', 'bar' 같은 짧은 영문 약어는 단어 경계로만 인정합니다.
// (그렇지 않으면 the, when, barrier 같은 일반 단어에 모두 걸려 점수가 왜곡됩니다)
const SHORT_ASCII = /^[a-z0-9]{1,3}$/;
const SHORT_ALLOWED = new Set(["he", "ut", "pt", "pa", "mt", "rt", "vt", "lt", "ndt", "vdr", "ctc", "dpt", "vbt"]);

function questionWords(question) {
  return question
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s./-]/gu, " ")
    .split(/\s+/)
    .map((w) => w.trim())
    .filter(Boolean);
}

// 검색어 목록 만들기: (질문 단어 + 조사 뗀 형태 + 동의어 사전 + AI가 만든 영어 검색어)

export function buildMatchers(question, synonymGroups, extraTerms = []) {
  const words = questionWords(question);
  const weights = new Map();

  const add = (term, weight, source) => {
    const kw = String(term || "").toLowerCase().trim();
    if (!kw) return;
    if (kw.length < 2 && !SHORT_ALLOWED.has(kw)) return;
    if (SHORT_ASCII.test(kw) && kw.length <= 2 && !SHORT_ALLOWED.has(kw)) return;
    if (EN_STOPWORDS.has(kw)) return;

    const existing = weights.get(kw);

    if (!existing || weight > existing.weight) {
      weights.set(kw, { weight, source });
    }
  };

  // 1. 사용자가 직접 입력한 검색어
  for (const w of words) {
    add(w, 2, "original");

    const stem = stripKoreanSuffix(w);
    if (stem) add(stem, 2, "original");
  }

  // 2. 동의어 확장 검색어
  const originalTerms = new Set(
    [...weights.keys()]
  );

  for (const kw of expandKeywords(question, synonymGroups)) {
    if (originalTerms.has(String(kw).toLowerCase().trim())) continue;
    add(kw, 1, "synonym");
  }

  // 3. AI가 추가한 검색어
  for (const term of extraTerms) {
    add(term, 1.5, "extra");

    const parts = String(term || "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);

    if (parts.length > 1) {
      for (const p of parts) add(p, 0.75, "extra");
    }
  }

  return [...weights.entries()].map(([kw, info]) => ({
    kw,
    weight: info.weight,
    source: info.source,
    re: ASCII_TERM.test(kw)
      ? new RegExp(`(?<![a-z0-9_])${escapeRegExp(kw)}(?![a-z0-9_])`, "g")
      : null,
  }));
}


const countMatch = (text, matcher) =>
  matcher.re ? (text.match(matcher.re) || []).length : countOccurrences(text, matcher.kw);

export function scoreChunks(chunks, matchers) {
  if (chunks.length === 0 || matchers.length === 0) return chunks.map((c) => ({ ...c, score: 0 }));

  const k1 = 1.2;
  const b = 0.75;
  const lowered = chunks.map((c) => ({
    content: (c.content || "").toLowerCase(),
    meta: `${c.doc_title || ""} ${c.doc_code || ""}`.toLowerCase(),
  }));
  const avgLen = lowered.reduce((sum, c) => sum + c.content.length, 0) / lowered.length || 1;

  // 각 검색어가 몇 개 조각에 나오는지(df) → 드문 단어일수록 높은 가중치(idf)
  const tf = matchers.map((m) => lowered.map((c) => countMatch(c.content, m)));
  const N = chunks.length;
  const idf = tf.map((row) => {
    const df = row.filter((n) => n > 0).length;
    return Math.log(1 + (N - df + 0.5) / (df + 0.5));
  });

  return chunks.map((chunk, i) => {
    const lenNorm = 1 - b + (b * lowered[i].content.length) / avgLen;
    let score = 0;
    matchers.forEach((m, j) => {
      const f = tf[j][i];
      if (f > 0) score += m.weight * idf[j] * ((f * (k1 + 1)) / (f + k1 * lenNorm));
      if (countMatch(lowered[i].meta, m) > 0) score += m.weight * 0.5;
    });
    return { ...chunk, score: Math.round(score * 100) / 100 };
  });
}

// ── 질문에 나온 사전 용어 → AI에게 알려 줄 용어 묶음 ─────────────────
// 동의어 사전은 원래 검색 점수에만 쓰여서, 문서 전체를 넘겨도 AI는 "IVI = Internal leak detection
// inspection"인 줄 몰라 "찾을 수 없다"고 답했습니다. 질문에 나온 묶음을 함께 넘깁니다.
const ASCII_TERM = /^[a-z0-9.\-\s]+$/;
function termInQuestion(lowerQuestion, term) {
  const t = String(term || "").toLowerCase().trim();
  if (!t) return false;
  // 영문 약어는 단어 경계로만 인정 (예: 'he'가 'the'에 걸리지 않게). 한글은 조사가 붙으므로 포함 여부로.
  if (ASCII_TERM.test(t)) {
    return new RegExp(`(?<![a-z0-9])${escapeRegExp(t)}(?![a-z0-9])`).test(lowerQuestion);
  }
  return lowerQuestion.includes(t);
}

export function matchedSynonymGroups(question, synonymGroups, max = 8) {
  const lowerQuestion = String(question || "").toLowerCase();
  const out = [];
  const seen = new Set();
  for (const group of synonymGroups) {
    const terms = [...new Set(group.map((t) => String(t || "").trim()).filter(Boolean))];
    if (terms.length < 2 || !terms.some((t) => termInQuestion(lowerQuestion, t))) continue;
    const key = terms.map((t) => t.toLowerCase()).sort().join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(terms);
    if (out.length >= max) break;
  }
  return out;
}

function glossaryBlock(groups) {
  if (!groups.length) return "";
  return `[사내 용어·약어 사전]\n아래 각 줄의 표현은 모두 같은 뜻입니다. 질문의 표현이 본문에 없으면 같은 줄의 다른 표현으로 찾으세요.\n${groups
    .map((g) => `- ${g.join(" = ")}`)
    .join("\n")}\n\n`;
}

export function selectRelevantChunks(chunks, question, synonymGroups, topK = TOP_K, extraTerms = []) {
  const matchers = buildMatchers(question, synonymGroups, extraTerms);
  return scoreChunks(chunks, matchers)
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

// ── 문서 단위 묶기 ─────────────────────────────────────────────
// GPT·Gemini 채팅이 바로 답을 찾은 이유는 "문서 전체"를 읽었기 때문입니다.
// 그래서 문서가 예산(글자 수) 안에 들어오면 조각 4개 대신 문서 전체를 쪽 순서대로 넘깁니다.

function chunkOrder(chunk) {
  const code = String(chunk.chunk_code || "");
  const n = Number(code.replace(/\D+/g, "")) || 0;
  // 본문(CHUNK) → AI 판독 보충(SUP) → 그림 분석(FIG) 순서
  return (code.startsWith("FIG-") ? 1_000_000 : code.startsWith("SUP-") ? 500_000 : 0) + n;
}

function pageOf(content) {
  const m = String(content || "").match(/^\[p\.(\d+)\]/);
  return m ? Number(m[1]) : null;
}

// 업로드할 때 조각끼리 200자씩 겹치게 잘랐으므로, 이어 붙일 때 겹친 부분을 뺍니다.
function stripOverlap(prev, next) {
  const body = next.replace(/^\[p\.\d+\]\s*/, "");
  const probe = body.slice(0, 60);
  if (probe.length < 20) return null;
  const tail = prev.slice(-500);
  const idx = tail.indexOf(probe);
  if (idx === -1) return null;
  const overlapLen = tail.length - idx;
  // 잘린 위치에서 그대로 이어 붙입니다. (단어 중간에서 잘렸어도 공백을 넣지 않음)
  return body.slice(overlapLen);
}

export function groupByDocument(chunks) {
  const docs = new Map();
  for (const c of chunks) {
    const code = String(c.doc_code || "");
    if (!docs.has(code)) docs.set(code, { docCode: code, docTitle: c.doc_title || code, chunks: [] });
    docs.get(code).chunks.push(c);
  }
  for (const doc of docs.values()) {
    doc.chunks.sort((a, b) => chunkOrder(a) - chunkOrder(b));
    doc.text = buildDocumentText(doc.chunks);
    doc.chars = doc.text.length;
  }
  return [...docs.values()];
}

function buildDocumentText(chunks) {
  let out = "";
  let prevPage = null;
  let prevContent = "";
  for (const c of chunks) {
    const content = String(c.content || "");
    const page = pageOf(content);
    const code = String(c.chunk_code || "");
    const isFigure = code.startsWith("FIG-");
    // AI 판독 보충 조각은 앞 조각과 이어 붙이지 않고 따로 둡니다. (내용 앞에 [AI 판독 보충] 표시가 있음)
    const isSupplement = code.startsWith("SUP-");
    if (!isFigure && !isSupplement && page !== null && page === prevPage) {
      const rest = stripOverlap(prevContent, content);
      out += rest !== null ? rest : " " + content.replace(/^\[p\.\d+\]\s*/, "");
    } else {
      out += (out ? "\n\n" : "") + (isFigure ? "[그림/도표 분석] " : "") + content;
    }
    prevPage = isFigure || isSupplement ? null : page;
    prevContent = content;
  }
  return out;
}

// 조각만 보낼 때: 상위 조각과 그 앞뒤 조각을 함께 넘겨 문맥이 끊기지 않게 합니다.
function buildChunkContext(doc, pickedIds, budget) {
  const ids = new Set();
  const list = doc.chunks;
  list.forEach((c, i) => {
    if (!pickedIds.has(c.id)) return;
    ids.add(c.id);
    if (list[i - 1]) ids.add(list[i - 1].id);
    if (list[i + 1]) ids.add(list[i + 1].id);
  });
  const selected = list.filter((c) => ids.has(c.id));
  let text = buildDocumentText(selected);
  if (text.length > budget) text = text.slice(0, budget);
  return text;
}

// ── 질문 → 영어 검색어 (Gemini 1회, 결과는 서버 메모리에 보관) ─────
const QUERY_PROMPT = `You help search engineering procedure documents (LNG carrier cargo containment, tightness / leak tests, NDT, vacuum decay, etc.). The documents are mostly written in English; the user asks in Korean.
Return ONLY JSON: {"en_terms": string[], "ko_terms": string[], "doc_codes": string[]}
- en_terms: 6-15 English words or short phrases that are likely to appear VERBATIM in the procedure text for this question (technical terms, abbreviations, units, common synonyms, singular forms).
- ko_terms: the key Korean nouns of the question without particles.
- doc_codes: codes from [Document list] that probably contain the answer. Empty array if unsure.
Do NOT answer the question.`;

async function rewriteQuery(ai, question, catalog, glossary = "") {
  const cache = getProcedureCache();
  const key = question.toLowerCase().replace(/\s+/g, " ").trim();
  const hit = cache.rewrites.get(key);
  if (hit) return hit;

  const listText = catalog.map((d) => `- ${d.docCode}: ${d.docTitle}`).join("\n").slice(0, 6000);
  const raw = await extractJson(ai, QUERY_PROMPT, `[Document list]\n${listText}\n\n${glossary}[Question]\n${question}`);
  const strings = (v) =>
    Array.isArray(v) ? v.map((s) => String(s || "").trim()).filter(Boolean).slice(0, 20) : [];
  const value = {
    terms: [...strings(raw?.en_terms), ...strings(raw?.ko_terms)],
    docCodes: strings(raw?.doc_codes).map((c) => c.toLowerCase()),
  };

  if (cache.rewrites.size >= PROCEDURE_ANSWER_MAX) {
    const oldestKey = cache.rewrites.keys().next().value;
    if (oldestKey !== undefined) cache.rewrites.delete(oldestKey);
  }
  cache.rewrites.set(key, value);
  return value;
}

// ── 수식 계산 질문 (게이뤼삭 법칙, VDR) ──────────────────────────
// AI는 질문에서 숫자만 뽑고(계산 금지), 실제 계산은 코드(lib/procedure-calc)가 합니다.
const CALC_VERB = /계산|구해|구하|얼마|산출|적용|환산|몇/;
const GAY_LUSSAC_RE = /게이\s*-?\s*뤼삭|gay[\s-]*lussac|온도\s*보정|온도에\s*의한\s*압력/i;
const VDR_CALC_RE = /VDR|vacuum\s*decay|CTC/i;

function detectCalcKind(question) {
  if (!CALC_VERB.test(question)) return null;
  const numbers = question.match(/-?\d+(?:[.,]\d+)?/g) || [];
  if (GAY_LUSSAC_RE.test(question) && numbers.length >= 3) return "gay";
  if (VDR_CALC_RE.test(question) && numbers.length >= 1) return "vdr";
  return null;
}

const GAY_EXTRACT_PROMPT = `Extract parameters for a Gay-Lussac (constant volume) pressure-temperature calculation from the user's Korean question.
Return ONLY JSON: {"p1":number|null,"p2":number|null,"t1":number|null,"t2":number|null,"tempUnit":"C"|"K"|"F","pressureKind":"absolute"|"gauge"|"unknown","pressureUnit":string|null,"atm1":number|null,"atm2":number|null}
Rules: copy numbers exactly as written; NEVER calculate, convert or guess; use null for anything not stated. p1,t1 are the initial values (초기); p2,t2 are the final values (마지막/최종). atm1/atm2 are atmospheric pressures only if stated.`;

const VDR_EXTRACT_PROMPT = `Extract parameters for a vacuum decay rate (VDR) calculation from the user's Korean question.
Return ONLY JSON: {"vdrM":number|null,"vis":number|null,"asb":number|null,"gas":"dry_air"|"nitrogen"|"custom"|null,"cgas":number|null,"ctc":number|null,"vdrN":number|null}
vdrM = measured VDR (mbar/h); vis = V_IS free volume (m3); asb = A_SB area of secondary barrier (m2); gas = dry air (건조공기) or nitrogen (질소); cgas only if the user states a custom factor; ctc = Cumulated Thermal Cycle factor; vdrN = normalized VDR if the user already gives it.
Rules: copy numbers exactly as written; NEVER calculate, convert or guess; use null for anything not stated.`;

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

async function extractJson(ai, instruction, question) {
  const model = process.env.GEMINI_MODEL || DEFAULT_MODEL;
  const models = [model, process.env.GEMINI_FALLBACK_MODEL].filter(Boolean);
  let lastErr = null;
  for (const m of models) {
    try {
      const response = await ai.models.generateContent({
        model: m,
        config: { responseMimeType: "application/json", systemInstruction: instruction },
        contents: question,
      });
      const text = String(response.text || "").replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
      return JSON.parse(text);
    } catch (err) {
      lastErr = err;
      if (!isTemporaryAiError(err)) break;
    }
  }
  throw lastErr;
}

function calcGayLussac(raw) {
  let p1 = num(raw.p1);
  let p2 = num(raw.p2);
  let t1 = num(raw.t1);
  let t2 = num(raw.t2);
  const unit = String(raw.pressureUnit || "").trim() || "(입력 단위)";
  const tempUnit = ["C", "K", "F"].includes(raw.tempUnit) ? raw.tempUnit : "C";
  const toC = (t) => (tempUnit === "K" ? t - 273.15 : tempUnit === "F" ? ((t - 32) * 5) / 9 : t);
  if (t1 !== null) t1 = toC(t1);
  if (t2 !== null) t2 = toC(t2);

  const missing = [];
  let note = "";
  if (raw.pressureKind === "gauge") {
    const atm1 = num(raw.atm1);
    const atm2 = num(raw.atm2) ?? atm1;
    if (atm1 === null) missing.push("대기압(게이지 압력을 절대압력으로 바꾸려면 필요)");
    else {
      if (p1 !== null) p1 += atm1;
      if (p2 !== null && atm2 !== null) p2 += atm2;
      note = "게이지 압력에 대기압을 더해 절대압력으로 바꿔 계산했습니다.";
    }
  } else if (raw.pressureKind !== "absolute") {
    note = "압력을 절대압력으로 보고 계산했습니다. 게이지 압력이라면 대기압을 함께 알려 주세요.";
  }
  if (p1 === null) missing.push("초기 압력");
  if (t1 === null) missing.push("초기 온도");
  if (t2 === null) missing.push("최종 온도");

  if (missing.length > 0) {
    return `게이뤼삭 계산에 필요한 값이 부족합니다: ${missing.join(", ")}.\n질문에 값을 함께 적어 주세요. (예: 초기 절대압 1000, 최종 절대압 1010, 초기 온도 20도, 최종 온도 25도)`;
  }
  const input = { p1, p2, t1c: t1, t2c: t2 };
  const result = gayLussac(input);
  if (!result) return "입력값으로는 계산할 수 없습니다. 압력은 0보다 커야 하고 온도는 절대영도(-273.15°C)보다 높아야 합니다.";
  return formatGayLussacAnswer(input, result, unit, note);
}

function calcVdr(raw) {
  const vdrM = num(raw.vdrM);
  const vis = num(raw.vis);
  const asb = num(raw.asb);
  const ctc = num(raw.ctc);
  let vdrN = num(raw.vdrN);
  const vdrNGiven = vdrN !== null;
  const missing = [];

  let cgas = null;
  let gasLabel = "";
  if (raw.gas === "dry_air") [cgas, gasLabel] = [CGAS_DRY_AIR, "건조공기"];
  else if (raw.gas === "nitrogen") [cgas, gasLabel] = [CGAS_NITROGEN, "질소"];
  else if (raw.gas === "custom" && num(raw.cgas) !== null) [cgas, gasLabel] = [num(raw.cgas), "입력값"];

  if (vdrN === null && (vdrM !== null || vis !== null || asb !== null)) {
    if (vdrM === null) missing.push("VDR_M(측정값, mbar/h)");
    if (vis === null) missing.push("V_IS(m³)");
    if (asb === null) missing.push("A_SB(m²)");
    if (cgas === null) missing.push("시험 가스(건조공기/질소)");
    if (missing.length === 0) vdrN = normalizeVdr({ vdrM, vis, asb, cgas });
    if (vdrN !== null && !Number.isFinite(vdrN)) {
      vdrN = null;
      missing.push("V_IS와 A_SB는 0보다 커야 합니다");
    }
  }

  const vdrMax = ctc !== null ? vdrMaxFromCtc(ctc) : null;
  if (ctc !== null && !Number.isFinite(vdrMax)) missing.push("CTC 값 확인(계산할 수 없는 값)");
  if (vdrN !== null && ctc === null) missing.push("CTC(VDR_max와 비교하려면 필요)");

  if (vdrN === null && (vdrMax === null || !Number.isFinite(vdrMax))) {
    if (missing.length === 0) return null; // 계산 질문이 아님 → 일반 절차서 검색으로
  }

  return formatVdrAnswer({
    vdrM,
    vis,
    asb,
    gasLabel,
    cgas,
    vdrN,
    vdrNGiven,
    ctc,
    vdrMax: Number.isFinite(vdrMax) ? vdrMax : null,
    missing,
  });
}

// 계산 질문이 아니면 null → 기존 절차서 검색·답변 흐름을 계속합니다.
async function tryCalculation(question, ai) {
  const kind = detectCalcKind(question);
  if (!kind) return null;
  const raw = await extractJson(ai, kind === "gay" ? GAY_EXTRACT_PROMPT : VDR_EXTRACT_PROMPT, question);
  if (!raw || typeof raw !== "object") return null;
  return kind === "gay" ? calcGayLussac(raw) : calcVdr(raw);
}

function isTemporaryAiError(err) {
  const status = err?.status ?? err?.code;
  const message = String(err?.message || "");
  return (
    status === 429 ||
    status === 503 ||
    /RESOURCE_EXHAUSTED|quota|rate.?limit|UNAVAILABLE|overloaded/i.test(message)
  );
}

function normalizeQuestionKey(question, docCode) {
  return `${(docCode || "").toLowerCase()}|${question.toLowerCase().replace(/\s+/g, " ").trim()}`;
}

// ── 원문 발췌 화면용 줄바꿈 정리 ──
// 표로 된 PDF는 칸 안에서 접힌 줄이 그대로 추출되어 "단어 몇 개마다 줄바꿈"이 됩니다.
// 문장 끝·항목 시작·쪽 표시가 아닌 줄바꿈은 띄어쓰기로 이어 붙입니다. (AI에 보내는 본문은 그대로 둠)
const KEEP_BREAK_AFTER = /([.!?。:]|다|요|음|함|됨|임)\s*$/;
const KEEP_BREAK_BEFORE = /^\s*(\[p\.\d+\]|[A-Z]{1,6}-?\d{2,4}\b|[•·▪■□○●◦*\-–]\s|\d{1,2}[.)]\s|[①-⑳]|#{1,4}\s|[A-Za-z가-힣/ ]{1,20}:\s)/;
export function tidyExcerpt(text) {
  // PDF 추출 글에는 \n 말고도 \r, 줄 구분 문자(U+2028·U+2029), 세로탭 등이 줄바꿈으로 섞여 있습니다.
  const lines = String(text || "").split(/\r\n|[\r\n\u2028\u2029\u000b\u000c\u0085]/);
  const out = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      if (out.length && out[out.length - 1] !== "") out.push("");
      continue;
    }
    const prev = out[out.length - 1];
    if (prev && !KEEP_BREAK_AFTER.test(prev) && !KEEP_BREAK_BEFORE.test(line)) {
      out[out.length - 1] = `${prev} ${line}`;
    } else {
      out.push(line);
    }
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function toExcerpts(selected) {
  return selected.map((c) => ({
    docCode: c.doc_code,
    docTitle: c.doc_title,
    content: String(c.chunk_code || "").startsWith("FIG-") ? c.content : tidyExcerpt(c.content),
    isFigure: String(c.chunk_code || "").startsWith("FIG-"),
  }));
}

function toSources(selected) {
  return selected.map((c) => ({
    docCode: c.doc_code,
    docTitle: c.doc_title,
    chunkCode: c.chunk_code,
    score: c.score,
  }));
}

const SYSTEM_INSTRUCTION = `
당신은 사내 절차서 안내 AI입니다. 절차서 본문은 대부분 영어 원문입니다.
반드시 아래 [DB 절차서 본문]에 적힌 내용만 근거로 한국어로 답하세요.
0. 본문은 문서 전체이거나 관련 부분입니다. 질문과 표현이 달라도(한국어↔영어, 약어, 동의어) 같은 뜻의 내용을 끝까지 찾아보세요. 표·목록·주석(Note)·그림 설명에 답이 있는 경우가 많습니다.
1. 본문에 없는 수치, 기준, 해석, 추측은 절대 만들어내지 마세요. 규격이나 일반 지식으로 내용을 보충하지 마세요.
2. 본문 전체를 확인해도 근거가 없을 때만 "${NOT_FOUND_ANSWER}"라고만 답하세요.
3. 영어를 한국어로 옮길 때 shall은 "~해야 한다(필수)", should는 "~하는 것이 권장됨", may는 "~할 수 있음(허용)", must는 "반드시"로 구분하세요. 수치·단위·부호(예: -800 mbarg)는 원문 그대로 쓰세요. 전문용어는 "한글(영어)" 형태로 병기하세요.
4. 문서마다 단위 표기(mbar, mbarg)나 부호가 다를 수 있습니다. 본문에 적힌 표기를 그대로 쓰고 임의로 환산하지 마세요.
5. [그림/도표 분석]으로 표시된 부분은 AI가 그림에서 읽은 설명입니다. 그 값을 쓰면 "(그림 기준)"이라고 표시하고, 그림에 숫자로 적혀 있지 않은 중간 값은 추정이라고 밝히세요.
5-0. [AI 판독 보충]으로 표시된 부분은 PDF 글꼴 문제로 텍스트 추출에서 빠진 줄을 AI가 원문에서 옮겨 적은 것입니다. 본문과 같은 근거로 쓰세요.
5-1. [사내 용어·약어 사전]이 주어지면 같은 줄의 표현은 같은 뜻으로 보세요. 예: 질문의 "IVI"가 본문에는 "Internal leak detection inspection"으로 적혀 있을 수 있습니다. 답변에서는 질문에 쓴 표현과 본문 표현을 함께 적으세요.
5-2. 질문에 특정 절차·검사명·약어가 포함되어 있으면 해당 개념과 직접 일치하는 본문을 우선 근거로 사용하세요. 서로 다른 절차나 검사에 관한 내용은 혼합하지 마세요. 사전에 등록된 동의어는 해당 용어를 찾기 위한 용도로만 사용하며, 다른 절차의 조건을 대신 적용하는 근거로 사용하지 마세요. 예를 들어 IVI(인터널)와 IBS는 서로 다른 개념이므로 IBS의 압력 조건을 IVI 검사 조건으로 답변하지 마세요.
6. 답변 마지막에 "원문:" 아래 근거가 된 영어 문장을 1~2개 그대로 인용하세요. (그림 분석이 근거인 경우는 생략 가능)
7. 참고한 절차서명과, 본문에 [p.N] 표기가 있으면 쪽수를 함께 적으세요. CHUNK 코드나 내부 조각 번호는 쓰지 마세요.
8. 화면은 수식을 그리지 못합니다. LaTeX($, \\text, \\times, ^{-3} 등)나 수식 문법을 절대 쓰지 말고, 본문처럼 일반 글자로 쓰세요. 예: 1 × 10⁻³ Pa·m³/s = 1 × 10⁻² mbar·L/s
`;


// ── 답변의 LaTeX 수식을 일반 글자로 바꿉니다 (AI가 규칙 8을 어겨도 화면에 $...$가 보이지 않게) ──
const SUPER = { "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹", "-": "⁻", "+": "⁺", "−": "⁻" };
const SUB = { "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄", "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉" };
const toScript = (txt, map) => {
  const t = String(txt).trim();
  return [...t].every((ch) => map[ch]) ? [...t].map((ch) => map[ch]).join("") : null;
};
const LATEX_SYMBOLS = [
  [/\\(?:cdot|cdotp|bullet)/g, "·"], [/\\times/g, "×"], [/\\div/g, "÷"], [/\\pm/g, "±"], [/\\mp/g, "∓"],
  [/\\(?:leq|le)(?![a-z])/g, "≤"], [/\\(?:geq|ge)(?![a-z])/g, "≥"], [/\\(?:neq|ne)(?![a-z])/g, "≠"],
  [/\\approx/g, "≈"], [/\\sim/g, "~"], [/\\to|\\rightarrow/g, "→"], [/\\leftarrow/g, "←"],
  [/\\Delta/g, "Δ"], [/\\delta/g, "δ"], [/\\mu/g, "µ"], [/\\Omega/g, "Ω"], [/\\alpha/g, "α"], [/\\beta/g, "β"],
  [/\\(?:circ|degree)/g, "°"], [/\\%/g, "%"], [/\\infty/g, "∞"], [/\\(?:,|;|:|!|quad|qquad|\s)/g, " "],
];
function latexToPlain(expr) {
  let t = String(expr);
  t = t.replace(/\^\s*\{([^{}]*)\}|\^\s*([0-9+\-−])/g, (m, a, b) => toScript(a ?? b, SUPER) ?? `^(${a ?? b})`);
  t = t.replace(/_\s*\{([^{}]*)\}|_\s*([0-9A-Za-z])/g, (m, a, b) => toScript(a ?? b, SUB) ?? (a ?? b));
  for (let i = 0; i < 3; i += 1) {
    t = t.replace(/\\(?:text|mathrm|mathbf|mathit|operatorname|textbf|rm)\s*\{([^{}]*)\}/g, "$1");
    t = t.replace(/\\(?:d|t)?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "($1)/($2)");
    t = t.replace(/\\sqrt\s*\{([^{}]*)\}/g, "√($1)");
  }
  for (const [re, ch] of LATEX_SYMBOLS) t = t.replace(re, ch);
  t = t.replace(/\\left|\\right/g, "").replace(/\\[a-zA-Z]+/g, "").replace(/[{}]/g, "");
  return t.replace(/\(([^()]{1,3})\)\/\(([^()]{1,3})\)/g, "$1/$2").replace(/[ \t]{2,}/g, " ").trim();
}
export function stripLatex(text) {
  if (!text || !/[$\\]/.test(text)) return text;
  return String(text)
    .replace(/\$\$([\s\S]+?)\$\$/g, (m, e) => latexToPlain(e))
    .replace(/\\\[([\s\S]+?)\\\]/g, (m, e) => latexToPlain(e))
    .replace(/\\\(([\s\S]+?)\\\)/g, (m, e) => latexToPlain(e))
    .replace(/\$([^$\n]+?)\$/g, (m, e) => (/\\[a-zA-Z]|[\^_]\s*[{0-9A-Za-z]/.test(e) ? latexToPlain(e) : m));
}

// 한 번의 질문에 AI로 보낼 본문 최대 글자 수 (영문 기준 약 4글자 = 1토큰)
// 기본 120,000자 ≈ 3만 토큰. 무료 한도(분당 토큰)에 걸리면 .env에서 줄이세요.
const CONTEXT_MAX_CHARS = Math.max(
  20_000,
  Number(process.env.PROCEDURE_CONTEXT_MAX_CHARS) || 120_000
);
const CHUNK_TOP_K = 10;
const DISPLAY_EXCERPTS = 4;

function docScore(scored, docCode) {
  const top = scored
    .filter((c) => c.doc_code === docCode && c.score > 0)
    .map((c) => c.score)
    .sort((a, b) => b - a)
    .slice(0, 3);
  return top.reduce((s, v) => s + v, 0);
}

/**
 * AI에 넘길 본문을 고릅니다.
 *  1) 대상 문서 전체가 예산 안에 들어오면 → 전체를 그대로 (재질문·검색어 변환 없이 Gemini 1회)
 *  2) 아니면 → Gemini로 질문을 영어 검색어로 바꾼 뒤 BM25로 문서를 고르고,
 *     그 문서가 예산 안이면 문서 전체, 크면 상위 조각+앞뒤 조각만
 */
async function buildContext({ pool, question, synonymGroups, ai, allowRewrite }) {
  const docs = groupByDocument(pool);
  const totalChars = docs.reduce((s, d) => s + d.chars, 0);
  const fitsAll = totalChars <= CONTEXT_MAX_CHARS;

  let rewrite = { terms: [], docCodes: [] };
  let rewriteTried = false;
  const tryRewrite = async () => {
    rewriteTried = true;
    if (!allowRewrite || !ai) return;
    try {
      rewrite = await rewriteQuery(ai, question, docs, glossaryBlock(matchedSynonymGroups(question, synonymGroups)));
    } catch (err) {
      if (isTemporaryAiError(err)) throw err;
      console.error("검색어 변환 실패(사전 검색만 사용):", err?.message || err);
    }
  };

  // 문서가 크면 처음부터 한글 → 영어 검색어 변환을 씁니다.
  if (!fitsAll) await tryRewrite();

  const rankDocs = () => {
    const matchers = buildMatchers(question, synonymGroups, rewrite.terms);
    const scored = scoreChunks(pool, matchers);
    const picked = new Set(rewrite.docCodes);
    const ranked = docs
      .map((d) => ({
        doc: d,
        score: docScore(scored, d.docCode) * (picked.has(d.docCode.toLowerCase()) ? 1.5 : 1) +
          (picked.has(d.docCode.toLowerCase()) ? 1 : 0),
      }))
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score);
    return { scored, ranked };
  };

  let { scored, ranked } = rankDocs();

  // 사전 검색만으로 아무것도 못 찾았을 때(예: 사전에 없는 한글 질문)
  //  1) 아직 안 했다면 영어 검색어 변환(Gemini 1회)을 해 보고
  //  2) 그래도 없고 문서 전체가 예산 안이면 문서 전체를 AI에게 넘깁니다. (한글 질문이 바로 "없음"으로 끝나지 않도록)
  if (ranked.length === 0 && !rewriteTried) {
    await tryRewrite();
    ({ scored, ranked } = rankDocs());
  }

  if (ranked.length === 0) {
    if (fitsAll) {
      return { strategy: "all-docs", docs, scored, parts: docs.map((d) => ({ doc: d, text: d.text })) };
    }
    return { strategy: "none", docs, scored, parts: [] };
  }

  const parts = [];
  let used = 0;
  for (const { doc } of ranked) {
    if (used + doc.chars <= CONTEXT_MAX_CHARS) {
      parts.push({ doc, text: doc.text });
      used += doc.chars;
    } else if (parts.length === 0 || used < CONTEXT_MAX_CHARS * 0.5) {
      // 문서가 너무 크면 그 문서에서 점수 높은 조각과 앞뒤 조각만
      const topIds = new Set(
        scored
          .filter((c) => c.doc_code === doc.docCode && c.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, CHUNK_TOP_K)
          .map((c) => c.id)
      );
      const text = buildChunkContext(doc, topIds, CONTEXT_MAX_CHARS - used);
      if (text) {
        parts.push({ doc, text, partial: true });
        used += text.length;
      }
    }
    if (used >= CONTEXT_MAX_CHARS * 0.9 || parts.length >= 3) break;
  }

  return { strategy: "ranked", docs, scored, parts };
}

/**
 * mode: "ai"     → 본문을 Gemini에 넘겨 한국어 답변 생성
 *       "search" → Gemini를 쓰지 않고 관련 원문 발췌만 반환
 * deps: 테스트용 주입 ({ supabase, ai })
 */
export async function answerProcedureQuestion({ question, docCode = null, mode = "ai" }, deps = {}) {
  const trimmedQuestion = String(question || "").trim().slice(0, MAX_QUESTION_LENGTH);
  if (!trimmedQuestion) {
    return { answer: "질문을 입력해 주세요.", sources: [], excerpts: [] };
  }

  const answerKey = normalizeQuestionKey(trimmedQuestion, docCode);
  const cache = getProcedureCache();

  // 같은 질문은 저장된 답변을 재사용합니다. (DB·Gemini 호출 모두 0)
  if (mode === "ai") {
    const hit = cache.answers.get(answerKey);
    if (hit && Date.now() - hit.at < PROCEDURE_ANSWER_TTL_MS) {
      return { ...hit.value, cached: true };
    }
  }

  // 수식 계산 질문: DB 조회 없이 Gemini 1회(숫자 추출)만 쓰고 계산은 코드가 합니다.
  if (mode === "ai") {
    try {
      const calcAnswer = await tryCalculation(trimmedQuestion, deps.ai || getAi());
      if (calcAnswer) {
        const calcResult = { answer: calcAnswer, sources: [], excerpts: [], calc: true };
        cache.answers.set(answerKey, { at: Date.now(), value: calcResult });
        return calcResult;
      }
    } catch (err) {
      if (isTemporaryAiError(err)) {
        return {
          answer: "",
          sources: [],
          excerpts: [],
          aiUnavailable: true,
          aiMessage: "AI 사용 한도를 초과했거나 일시적으로 응답할 수 없습니다. 잠시 후 다시 시도하거나 '계산기' 탭에서 직접 입력해 계산해 주세요.",
        };
      }
      console.error("계산 질문 처리 실패(일반 검색으로 진행):", err?.message || err);
    }
  }

  const supabase = deps.supabase || getSupabase();
  const [allChunks, synonymGroups, allFigures] = await Promise.all([
    getActiveChunks(supabase),
    getSynonymGroups(supabase),
    getFigures(supabase), // 서버 메모리 보관 (표가 없으면 빈 목록)
  ]);

  // 등록된 그림(그래프·플로우차트): 질문 키워드와 맞는 그림을 찾습니다. (AI 호출 없음)
  //  - "그래프 보여줘"처럼 그림을 직접 요청하면 AI 없이 그림만 바로 보여줍니다.
  //  - 일반 질문은 아주 잘 맞는 그림이 있을 때만 답변 아래에 덧붙입니다.
  const figureIntent = isFigureRequest(trimmedQuestion);
  let figures = [];
  if (allFigures.length > 0) {
    const figureMatchers = buildMatchers(figureIntent ? figureQueryText(trimmedQuestion) : trimmedQuestion, synonymGroups);
    figures = toClientFigures(
      supabase,
      pickFigures(allFigures, figureMatchers, { intent: figureIntent, docCode })
    );
  }
  const withFigures = (r) => (figures.length > 0 ? { ...r, figures } : r);

  if (figureIntent && figures.length > 0) {
    return {
      answer: `관련 그림 ${figures.length}건을 찾았습니다. (절차서에서 등록해 둔 원본 이미지입니다)`,
      sources: [],
      excerpts: [],
      figures,
      figureOnly: true,
      mode,
    };
  }

  // "그래프 보여줘"처럼 그림 이름이 없는 요청은 AI를 쓰지 않고 등록된 그림 목록을 안내합니다.
  if (figureIntent && allFigures.length > 0 && !figureQueryText(trimmedQuestion).replace(/[^\p{L}\p{N}]/gu, "")) {
    const titles = allFigures.slice(0, 15).map((f) => `• ${f.title}`).join("\n");
    return {
      answer: `어떤 그림을 보여드릴까요? 그림 이름이나 키워드를 함께 적어 주세요. (예: PBGT 펌핑 그래프)\n\n등록된 그림\n${titles}`,
      sources: [],
      excerpts: [],
      mode,
    };
  }

  const wantedCode = docCode ? String(docCode).trim().toLowerCase() : "";
  const pool = wantedCode
    ? allChunks.filter((c) => String(c.doc_code || "").toLowerCase() === wantedCode)
    : allChunks;

  if (pool.length === 0) {
    return {
      answer: wantedCode
        ? "입력한 문서 코드의 절차서가 없습니다. 문서 코드를 확인하거나 비워 두고 다시 질문해 주세요."
        : "등록된 절차서가 없습니다.",
      sources: [],
      excerpts: [],
    };
  }

  // 원문만 보기: AI 없이 사전 검색만
  if (mode === "search") {
    const selected = selectRelevantChunks(pool, trimmedQuestion, synonymGroups, 6);
    if (selected.length === 0) return withFigures({ answer: NOT_FOUND_ANSWER, sources: [], excerpts: [], mode: "search" });
    return withFigures({ answer: "", sources: toSources(selected), excerpts: toExcerpts(selected), mode: "search" });
  }

  const ai = deps.ai || getAi();
  let context;
  try {
    context = await buildContext({ pool, question: trimmedQuestion, synonymGroups, ai, allowRewrite: true });
  } catch (err) {
    if (!isTemporaryAiError(err)) throw err;
    // 검색어 변환 단계에서 한도 초과 → 사전 검색 결과 원문이라도 보여줍니다.
    const fallback = selectRelevantChunks(pool, trimmedQuestion, synonymGroups, DISPLAY_EXCERPTS);
    return withFigures({
      answer: "",
      sources: toSources(fallback),
      excerpts: toExcerpts(fallback),
      aiUnavailable: true,
      aiMessage: "AI 사용 한도를 초과했거나 일시적으로 응답할 수 없습니다. 아래 절차서 원문 발췌를 확인해 주세요.",
    });
  }

  // 화면 표시용 근거 후보 (AI에는 문서 전체가 가더라도 화면에는 관련 조각만)
  const usedCodes = new Set(context.parts.map((p) => p.doc.docCode));
  const display = context.scored
    .filter((c) => c.score > 0 && (usedCodes.size === 0 || usedCodes.has(c.doc_code)))
    .sort((a, b) => b.score - a.score)
    .slice(0, DISPLAY_EXCERPTS);

  if (context.parts.length === 0) {
    return withFigures({ answer: NOT_FOUND_ANSWER, sources: [], excerpts: [] });
  }

  const sources = display.length
    ? toSources(display)
    : context.parts.map((p) => ({ docCode: p.doc.docCode, docTitle: p.doc.docTitle, chunkCode: "", score: 0 }));
  const excerpts = toExcerpts(display);

  const contextBlock = context.parts
    .map(
      (p) =>
        `[절차서명: ${p.doc.docTitle} (${p.doc.docCode})${p.partial ? " · 관련 부분 발췌" : " · 문서 전체"}]\n${p.text}`
    )
    .join("\n\n=====\n\n");

  const models = [process.env.GEMINI_MODEL || DEFAULT_MODEL, process.env.GEMINI_FALLBACK_MODEL]
    .filter(Boolean)
    .filter((m, i, arr) => arr.indexOf(m) === i);

  let response = null;
  let temporaryFailure = false;

  for (const model of models) {
    try {
      response = await ai.models.generateContent({
        model,
        config: { systemInstruction: SYSTEM_INSTRUCTION, temperature: 0.1 },
        contents: `
${glossaryBlock(matchedSynonymGroups(trimmedQuestion, synonymGroups))}[DB 절차서 본문]
${contextBlock}

[질문]
${trimmedQuestion}
`,
      });
      break;
    } catch (err) {
      if (isTemporaryAiError(err)) {
        temporaryFailure = true;
        console.error(`Gemini 일시 오류(${model}):`, err?.status || "", String(err?.message || "").slice(0, 200));
        continue;
      }
      throw err;
    }
  }

  // 한도 초과 등으로 AI 답변을 못 받아도, 찾은 원문 발췌는 그대로 보여줍니다.
  if (!response) {
    return withFigures({
      answer: "",
      sources,
      excerpts,
      aiUnavailable: temporaryFailure,
      aiMessage:
        "AI 사용 한도를 초과했거나 일시적으로 응답할 수 없습니다. 아래 절차서 원문 발췌를 확인해 주세요.",
    });
  }

  const result = withFigures({
    answer: stripLatex(response.text) || "답변을 생성하지 못했습니다.",
    sources,
    excerpts,
    strategy: context.strategy,
  });

  // "찾을 수 없음" 답변은 저장하지 않습니다. (동의어를 추가하거나 문서를 올린 뒤 바로 다시 물어볼 수 있게)
  const notFound = !response.text || response.text.trim().startsWith(NOT_FOUND_ANSWER.slice(0, 12));
  if (!notFound) {
    if (cache.answers.size >= PROCEDURE_ANSWER_MAX) {
      const oldestKey = cache.answers.keys().next().value;
      if (oldestKey !== undefined) cache.answers.delete(oldestKey);
    }
    cache.answers.set(answerKey, { at: Date.now(), value: result });
  }

  return result;
}
