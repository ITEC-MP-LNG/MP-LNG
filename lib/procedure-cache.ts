// 절차서 질의응답용 서버 메모리 캐시 (Supabase 호출 최소화)
// - 서버(람다) 인스턴스가 살아 있는 동안만 유지되며, DB·Storage를 쓰지 않습니다.
// - 라우트별로 번들이 나뉘어도 같은 캐시를 공유하도록 globalThis에 보관합니다.

export type ProcedureChunkRow = {
  id: string | number;
  doc_code: string;
  doc_title: string;
  chunk_code: string;
  content: string;
};

type AnswerCacheValue = {
  at: number;
  value: unknown;
};

type ProcedureCacheState = {
  chunks: ProcedureChunkRow[] | null;
  chunksAt: number;
  synonyms: string[][] | null;
  synonymsAt: number;
  answers: Map<string, AnswerCacheValue>;
  // 질문 → 영어 검색어 변환 결과 (같은 질문이면 Gemini를 다시 부르지 않음)
  rewrites: Map<string, { terms: string[]; docCodes: string[] }>;
  rate: Map<string, number[]>;
};

// 문서·동의어 캐시 유지 시간. 다른 인스턴스에서 올린 변경은 최대 이 시간 뒤에 반영됩니다.
export const PROCEDURE_DATA_TTL_MS = 10 * 60 * 1000;
// 같은 질문의 답변 재사용 시간
export const PROCEDURE_ANSWER_TTL_MS = 30 * 60 * 1000;
export const PROCEDURE_ANSWER_MAX = 200;

const g = globalThis as unknown as { __procedureCache?: ProcedureCacheState };

export function getProcedureCache(): ProcedureCacheState {
  if (g.__procedureCache && !g.__procedureCache.rewrites) {
    // 개발 서버 핫리로드로 예전 형태의 캐시가 남아 있는 경우
    g.__procedureCache.rewrites = new Map();
  }
  if (!g.__procedureCache) {
    g.__procedureCache = {
      chunks: null,
      chunksAt: 0,
      synonyms: null,
      synonymsAt: 0,
      answers: new Map(),
      rewrites: new Map(),
      rate: new Map(),
    };
  }
  return g.__procedureCache;
}

// 업로드·삭제·이름변경·동의어 변경 직후 호출합니다. (현재 인스턴스 즉시 반영)
export function invalidateProcedureCache() {
  const state = getProcedureCache();
  state.chunks = null;
  state.chunksAt = 0;
  state.synonyms = null;
  state.synonymsAt = 0;
  state.answers.clear();
  state.rewrites.clear();
}

// 사용자별 분당 질문 횟수 제한 (서버 메모리, 최선 노력 방식)
export function isRateLimited(key: string, limit = 10, windowMs = 60 * 1000) {
  const state = getProcedureCache();
  const now = Date.now();
  const recent = (state.rate.get(key) || []).filter((t) => now - t < windowMs);
  if (recent.length >= limit) {
    state.rate.set(key, recent);
    return true;
  }
  recent.push(now);
  state.rate.set(key, recent);
  if (state.rate.size > 500) {
    for (const [k, times] of state.rate) {
      if (times.every((t) => now - t >= windowMs)) state.rate.delete(k);
    }
  }
  return false;
}
