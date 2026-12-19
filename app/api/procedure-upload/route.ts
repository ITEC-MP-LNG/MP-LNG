import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { GoogleGenAI } from "@google/genai";
import { extractText } from "unpdf";
import { verifyProcedureAdmin } from "@/lib/procedure-auth";
import { invalidateProcedureCache } from "@/lib/procedure-cache";

export const runtime = "nodejs";
// 그림 분석(Gemini)은 시간이 걸릴 수 있어 넉넉히 둡니다. (Hobby 최대 범위 안)
export const maxDuration = 120;

type ChunkRow = { chunk_code: string; content: string };

const FIGURE_PROMPT = `You are reading an engineering procedure PDF.
List ONLY the figures, graphs, curves, diagrams, flowcharts, captioned photos and data tables that carry information. Skip ordinary paragraphs.
For each one output exactly this block:

### FIGURE p.<page number>: <caption or short title>
Type: <graph | diagram | flowchart | table | photo>
Description: <what it shows, 1-3 sentences>
Axes/Units: <for graphs: axis names and units, otherwise "n/a">
Values: <numbers that are explicitly printed on the figure or table, one "x -> y" per line or a markdown table>

Rules:
- Write in English. Keep original labels, symbols and units exactly (for example "-800 mbarg", "mbars").
- NEVER invent numbers. Only write values that are printed. If you must read a value from a curve, mark it "(approx.)".
- If something is unreadable, write "unreadable".
- Keep every block under 1500 characters.`;

const SCANNED_EXTRA = `
This PDF has no selectable text. Also transcribe all body text verbatim in English or the original language, one block per page, as:

### TEXT p.<page number>:
<verbatim text>`;

function buildDocMeta(
  fileName: string,
  customTitle?: string | null,
  customCode?: string | null
) {
  const baseName = path
    .basename(fileName || "procedure.pdf", path.extname(fileName || ""))
    .trim();
  const docTitle = (customTitle && customTitle.trim()) || baseName || "제목미상 절차서";
  const rawCode = (customCode && customCode.trim()) || baseName;
  const docCode =
    rawCode
      .toUpperCase()
      .replace(/[^A-Z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || `DOC-${Date.now()}`;

  return { docCode, docTitle };
}

function cleanText(text: string) {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function splitText(text: string, chunkSize: number, overlap: number) {
  const pieces: string[] = [];
  let start = 0;
  while (start < text.length) {
    const end = Math.min(start + chunkSize, text.length);
    const piece = text.slice(start, end).trim();
    if (piece) pieces.push(piece);
    if (end >= text.length) break;
    start += chunkSize - overlap;
  }
  return pieces;
}

// 쪽별로 나누어 저장해 답변에 쪽수([p.N])를 붙일 수 있게 합니다.
function chunkPages(pages: string[], chunkSize = 1200, overlap = 200): ChunkRow[] {
  const chunks: ChunkRow[] = [];
  let index = 1;
  pages.forEach((raw, i) => {
    const cleaned = cleanText(raw || "");
    if (!cleaned) return;
    for (const piece of splitText(cleaned, chunkSize, overlap)) {
      chunks.push({ chunk_code: `CHUNK-${index}`, content: `[p.${i + 1}] ${piece}` });
      index += 1;
    }
  });
  return chunks;
}

type ParsedBlock = { kind: "FIGURE" | "TEXT"; page: number | null; title: string; body: string };

function parseGeminiBlocks(raw: string): ParsedBlock[] {
  const blocks: ParsedBlock[] = [];
  let current: ParsedBlock | null = null;
  const heading = /^#{2,4}\s*(FIGURE|TEXT)\s+p\.\s*(\d+|\?)\s*:?\s*(.*)$/i;

  for (const line of raw.replace(/\r\n/g, "\n").split("\n")) {
    const m = line.match(heading);
    if (m) {
      if (current) blocks.push(current);
      current = {
        kind: m[1].toUpperCase() as "FIGURE" | "TEXT",
        page: m[2] === "?" ? null : Number(m[2]),
        title: m[3].trim(),
        body: "",
      };
    } else if (current) {
      current.body += line + "\n";
    }
  }
  if (current) blocks.push(current);
  return blocks.filter((b) => b.body.trim() || b.title);
}

// PDF 전체를 Gemini에 1회 보내 그림·도표를 영어 글로 바꿉니다. (업로드할 때 한 번만)
async function analyzeWithGemini(base64: string, scanned: boolean) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY 환경변수가 없습니다.");

  const ai = new GoogleGenAI({ apiKey });
  const response = await ai.models.generateContent({
    model:
      process.env.GEMINI_VISION_MODEL ||
      process.env.GEMINI_MODEL ||
      "gemini-3.5-flash-lite",
    contents: [
      {
        role: "user",
        parts: [
          { inlineData: { mimeType: "application/pdf", data: base64 } },
          { text: FIGURE_PROMPT + (scanned ? SCANNED_EXTRA : "") },
        ],
      },
    ],
  });

  return parseGeminiBlocks(response.text || "");
}

// ── 본문 보완: PDF의 글꼴이 깨져 텍스트 추출에서 빠진 줄을 AI 판독으로 채웁니다 ─────
// 예) 마지막 줄 "• Internal leak detection inspection (...)"이 글꼴 오류로 추출되지 않아 DB에 없던 경우
const TRANSCRIBE_PROMPT = `Transcribe ALL text of this PDF exactly as printed, page by page, including bullet lines, notes, footnotes and text inside tables.
Output one block per page:

### TEXT p.<page number>:
<verbatim text, keep original line breaks>

Rules:
- Do not summarize, translate or skip anything. Keep numbers, symbols and units exactly (for example "≥ 1%", "-800 mbarg").
- Do not describe images. Text only.`;

const normLine = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const wordsOf = (t: string) => t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);

// 추출 결과가 불완전해 보이는지(글머리표만 남은 줄, 깨진 문자) 간단히 확인합니다.
function looksIncomplete(pages: string[]) {
  return pages.some((p) =>
    /\uFFFD/.test(p) ||
    String(p || "").split("\n").some((line) => /^\s*[•·▪■□●○◦\-–]\s*$/.test(line))
  );
}

// AI가 옮겨 적은 줄 중 추출 텍스트에 없는 줄만 골라 쪽별 보충 조각으로 만듭니다.
function buildSupplementChunks(pages: string[], blocks: ParsedBlock[]): ChunkRow[] {
  const allNorm = normLine(pages.join(" "));
  const allWords = new Set(wordsOf(pages.join(" ")));
  const byPage = new Map<number, string[]>();

  for (const b of blocks.filter((x) => x.kind === "TEXT" && x.page)) {
    for (const rawLine of b.body.split("\n")) {
      const line = rawLine.replace(/\s+/g, " ").trim();
      const n = normLine(line);
      if (n.length < 8 || allNorm.includes(n)) continue;
      // 띄어쓰기·줄바꿈 차이로 생긴 가짜 차이는 단어 대부분이 이미 있으면 건너뜁니다.
      const words = wordsOf(line);
      if (words.length >= 4 && words.filter((w) => allWords.has(w)).length / words.length >= 0.9) continue;
      const list = byPage.get(b.page as number) || [];
      list.push(line);
      byPage.set(b.page as number, list);
    }
  }

  const out: ChunkRow[] = [];
  let index = 1;
  [...byPage.entries()].sort((a, b) => a[0] - b[0]).forEach(([page, lines]) => {
    for (const piece of splitText(lines.join("\n"), 1200, 0)) {
      out.push({ chunk_code: `SUP-${index}`, content: `[p.${page}] [AI 판독 보충] ${piece}` });
      index += 1;
    }
  });
  return out;
}

async function transcribeWithGemini(base64: string) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY 환경변수가 없습니다.");
  const ai = new GoogleGenAI({ apiKey });
  const response = await ai.models.generateContent({
    model: process.env.GEMINI_VISION_MODEL || process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
    config: { temperature: 0 },
    contents: [
      {
        role: "user",
        parts: [
          { inlineData: { mimeType: "application/pdf", data: base64 } },
          { text: TRANSCRIBE_PROMPT },
        ],
      },
    ],
  });
  return parseGeminiBlocks(response.text || "");
}

export async function POST(request: NextRequest) {
  try {
    const supabaseUrl = process.env.SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !serviceRoleKey) {
      return NextResponse.json(
        { error: "서버 환경변수(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)가 없습니다." },
        { status: 500 }
      );
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey);

    // 관리자 확인(세션 쿠키 + DB 1회). 파일을 읽기 전에 먼저 거릅니다.
    const verifiedAdmin = await verifyProcedureAdmin(supabase, request);
    if (!verifiedAdmin) {
      return NextResponse.json(
        { error: "절차서 PDF 업로드는 관리자 계정만 가능합니다." },
        { status: 403 }
      );
    }

    const formData = await request.formData();
    const customTitle = String(formData.get("docTitle") || "").trim() || null;
    const customCode = String(formData.get("docCode") || "").trim() || null;
    const analyzeFigures = String(formData.get("analyzeFigures") || "") === "1";
    const supplementText = String(formData.get("supplementText") || "") === "1";
    const file = formData.get("file");

    if (!file || typeof (file as any)?.arrayBuffer !== "function") {
      return NextResponse.json({ error: "업로드할 PDF 파일을 선택해 주세요." }, { status: 400 });
    }

    const pdfFile = file as File;
    const isPdf =
      pdfFile.type === "application/pdf" ||
      String(pdfFile.name || "").toLowerCase().endsWith(".pdf");

    if (!isPdf) {
      return NextResponse.json({ error: "PDF 파일만 업로드할 수 있습니다." }, { status: 400 });
    }

    const arrayBuffer = await pdfFile.arrayBuffer();
    // unpdf가 넘겨받은 바이트를 가져가 버리므로, Gemini용 base64는 먼저 복사해 둡니다.
    const base64 = analyzeFigures || supplementText ? Buffer.from(new Uint8Array(arrayBuffer)).toString("base64") : "";
    const bytes = new Uint8Array(arrayBuffer);

    const extracted = await extractText(bytes, { mergePages: false });
    const pages: string[] = Array.isArray(extracted.text)
      ? extracted.text
      : [String(extracted.text || "")];

    let chunks = chunkPages(pages);
    const hasText = chunks.length > 0;

    const figureChunks: ChunkRow[] = [];
    let figureWarning = "";
    let figurePreview = "";

    if (analyzeFigures) {
      try {
        const blocks = await analyzeWithGemini(base64, !hasText);

        if (!hasText) {
          // 스캔본: Gemini가 옮겨 적은 본문으로 쪽별 조각을 만듭니다.
          const scannedPages: string[] = [];
          for (const b of blocks.filter((x) => x.kind === "TEXT" && x.page)) {
            scannedPages[(b.page as number) - 1] =
              (scannedPages[(b.page as number) - 1] || "") + "\n" + b.body;
          }
          chunks = chunkPages(scannedPages);
        }

        let figIndex = 1;
        for (const b of blocks.filter((x) => x.kind === "FIGURE")) {
          const label = `${b.page ? `[p.${b.page}] ` : ""}[FIGURE] ${b.title}`.trim();
          const body = cleanText(b.body);
          for (const piece of splitText(`${label}\n${body}`, 1500, 150)) {
            figureChunks.push({ chunk_code: `FIG-${figIndex}`, content: piece });
            figIndex += 1;
          }
        }
        figurePreview = figureChunks
          .map((c) => c.content)
          .join("\n\n")
          .slice(0, 1500);
      } catch (err: any) {
        console.error("그림 분석 실패:", err?.message || err);
        figureWarning =
          "그림·도표 분석에 실패했습니다(AI 사용 한도 초과 등). 본문 텍스트만 저장했습니다. 나중에 다시 올리면 분석할 수 있습니다.";
      }
    }

    // 본문 보완 (텍스트가 있는 PDF만. 스캔본은 위 그림 분석이 본문 전체를 옮겨 적습니다)
    const supplementChunks: ChunkRow[] = [];
    let supplementWarning = "";
    if (supplementText && hasText) {
      try {
        supplementChunks.push(...buildSupplementChunks(pages, await transcribeWithGemini(base64)));
      } catch (err: any) {
        console.error("본문 보완 실패:", err?.message || err);
        supplementWarning = "AI 본문 보완에 실패했습니다(AI 사용 한도 초과 등). 추출된 본문만 저장했습니다.";
      }
    } else if (hasText && looksIncomplete(pages)) {
      supplementWarning =
        "이 PDF는 일부 글자가 추출되지 않았을 수 있습니다(글꼴 문제). 질문에 답을 못 하면 'AI 본문 보완'을 켜고 다시 올려 주세요.";
    }

    const allChunks = [...chunks, ...figureChunks, ...supplementChunks];

    if (allChunks.length === 0) {
      return NextResponse.json(
        {
          error: analyzeFigures
            ? "PDF에서 읽을 수 있는 내용이 없습니다."
            : "PDF에서 추출된 텍스트가 없습니다. 스캔 이미지 PDF라면 '그림·도표 분석 포함'을 켜고 다시 올려 주세요.",
        },
        { status: 400 }
      );
    }

    const { docCode, docTitle } = buildDocMeta(pdfFile.name, customTitle, customCode);

    await supabase
      .from("procedure_chunks")
      .update({ is_active: false })
      .eq("doc_code", docCode)
      .eq("is_active", true);

    const rows = allChunks.map((c) => ({
      doc_code: docCode,
      doc_title: docTitle,
      chunk_code: c.chunk_code,
      content: c.content,
      is_active: true,
    }));

    const { error: insertError } = await supabase.from("procedure_chunks").insert(rows);

    if (insertError) {
      return NextResponse.json({ error: `DB 저장 실패: ${insertError.message}` }, { status: 500 });
    }

    invalidateProcedureCache();

    return NextResponse.json(
      {
        success: true,
        docCode,
        docTitle,
        chunkCount: rows.length,
        textChunkCount: chunks.length,
        figureChunkCount: figureChunks.length,
        figureWarning,
        figurePreview,
        supplementChunkCount: supplementChunks.length,
        supplementWarning,
        supplementPreview: supplementChunks.map((c) => c.content).join("\n").slice(0, 800),
      },
      { status: 200 }
    );
  } catch (err: any) {
    console.error("procedure-upload API 오류:", err);
    return NextResponse.json(
      { error: err?.message || "PDF 업로드 및 조각 처리 중 오류가 발생했습니다." },
      { status: 500 }
    );
  }
}
