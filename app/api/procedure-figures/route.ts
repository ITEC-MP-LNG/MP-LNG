// app/api/procedure-figures/route.ts
// 절차서 그림(그래프·플로우차트) 관리 API — 관리자 전용
//  GET    : 등록된 그림 목록
//  POST   : 그림 등록 (multipart: file, title, keywords, caption, docCode, page)
//  PATCH  : 제목·키워드·설명 수정 (JSON)
//  DELETE : 그림 삭제 (JSON: { id })
import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { verifyProcedureAdmin } from "@/lib/procedure-auth";
import { invalidateProcedureCache } from "@/lib/procedure-cache";
import {
  FIGURE_BUCKET,
  invalidateFigureCache,
  toClientFigures,
  type FigureRow,
} from "@/lib/procedure-figures";

export const runtime = "nodejs";

const MAX_FILE_BYTES = 3 * 1024 * 1024; // 서버 업로드 한도(약 4.5MB) 안쪽
const MAX_FIGURES = 300;
const EXT_BY_TYPE: Record<string, string> = {
  "image/webp": "webp",
  "image/png": "png",
  "image/jpeg": "jpg",
};

const SELECT = "id, title, caption, keywords, doc_code, page, image_path";

function getSupabase() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key);
}

function parseKeywords(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : String(raw || "").split(/[,，、\n]+/);
  const out: string[] = [];
  for (const item of list) {
    const k = String(item || "").trim().slice(0, 60);
    if (k && !out.some((x) => x.toLowerCase() === k.toLowerCase())) out.push(k);
    if (out.length >= 40) break;
  }
  return out;
}

const cleanText = (v: unknown, max: number) => String(v || "").trim().slice(0, max);

function parsePage(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n < 100000 ? n : null;
}

function invalidateAll() {
  invalidateFigureCache();
  invalidateProcedureCache(); // 저장된 답변에 이전 그림 목록이 남지 않도록 함께 비움
}

async function requireAdmin(request: NextRequest) {
  const supabase = getSupabase();
  if (!supabase) {
    return { error: NextResponse.json({ error: "서버 환경변수(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)가 없습니다." }, { status: 500 }) };
  }
  const admin = await verifyProcedureAdmin(supabase, request);
  if (!admin) {
    return { error: NextResponse.json({ error: "그림 관리는 관리자 계정만 가능합니다." }, { status: 403 }) };
  }
  return { supabase };
}

export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdmin(request);
    if (auth.error) return auth.error;
    const { supabase } = auth;

    const { data, error } = await supabase!
      .from("procedure_figures")
      .select(SELECT)
      .eq("is_active", true)
      .order("created_at", { ascending: false })
      .limit(MAX_FIGURES);
    if (error) return NextResponse.json({ error: `그림 목록 조회 실패: ${error.message}` }, { status: 500 });

    return NextResponse.json({ figures: toClientFigures(supabase!, (data || []) as FigureRow[]) });
  } catch (err: any) {
    console.error("procedure-figures GET 오류:", err);
    return NextResponse.json({ error: err?.message || "그림 목록을 불러오지 못했습니다." }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireAdmin(request);
    if (auth.error) return auth.error;
    const supabase = auth.supabase!;

    const form = await request.formData();
    const file = form.get("file");
    const title = cleanText(form.get("title"), 120);
    const caption = cleanText(form.get("caption"), 500) || null;
    const docCode = cleanText(form.get("docCode"), 32) || null;
    const page = parsePage(form.get("page"));
    const keywords = parseKeywords(form.get("keywords"));

    if (!title) return NextResponse.json({ error: "그림 이름을 입력해 주세요." }, { status: 400 });
    if (!file || typeof (file as any)?.arrayBuffer !== "function") {
      return NextResponse.json({ error: "이미지 파일을 선택해 주세요." }, { status: 400 });
    }
    const image = file as File;
    const ext = EXT_BY_TYPE[image.type];
    if (!ext) return NextResponse.json({ error: "webp, png, jpg 이미지만 올릴 수 있습니다." }, { status: 400 });
    if (image.size > MAX_FILE_BYTES) {
      return NextResponse.json({ error: "이미지가 너무 큽니다. (최대 3MB) 크기를 줄여 다시 올려 주세요." }, { status: 413 });
    }

    const { count } = await supabase
      .from("procedure_figures")
      .select("id", { count: "exact", head: true })
      .eq("is_active", true);
    if ((count || 0) >= MAX_FIGURES) {
      return NextResponse.json({ error: `그림은 최대 ${MAX_FIGURES}장까지 등록할 수 있습니다.` }, { status: 400 });
    }

    const imagePath = `${randomUUID()}.${ext}`;
    const bytes = new Uint8Array(await image.arrayBuffer());
    const { error: uploadError } = await supabase.storage
      .from(FIGURE_BUCKET)
      .upload(imagePath, bytes, { contentType: image.type, upsert: false, cacheControl: "31536000" });
    if (uploadError) {
      return NextResponse.json({ error: `이미지 저장 실패: ${uploadError.message}` }, { status: 500 });
    }

    const { data, error } = await supabase
      .from("procedure_figures")
      .insert({ title, caption, keywords, doc_code: docCode, page, image_path: imagePath })
      .select(SELECT)
      .single();
    if (error) {
      await supabase.storage.from(FIGURE_BUCKET).remove([imagePath]); // 저장 실패 시 파일도 정리
      return NextResponse.json({ error: `그림 정보 저장 실패: ${error.message}` }, { status: 500 });
    }

    invalidateAll();
    return NextResponse.json({ success: true, figure: toClientFigures(supabase, [data as FigureRow])[0] });
  } catch (err: any) {
    console.error("procedure-figures POST 오류:", err);
    return NextResponse.json({ error: err?.message || "그림 등록 중 오류가 발생했습니다." }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const auth = await requireAdmin(request);
    if (auth.error) return auth.error;
    const supabase = auth.supabase!;

    const body = await request.json();
    const id = cleanText(body?.id, 64);
    const title = cleanText(body?.title, 120);
    if (!id) return NextResponse.json({ error: "id 값이 필요합니다." }, { status: 400 });
    if (!title) return NextResponse.json({ error: "그림 이름을 입력해 주세요." }, { status: 400 });

    const { data, error } = await supabase
      .from("procedure_figures")
      .update({
        title,
        caption: cleanText(body?.caption, 500) || null,
        keywords: parseKeywords(body?.keywords),
        doc_code: cleanText(body?.docCode, 32) || null,
        page: parsePage(body?.page),
      })
      .eq("id", id)
      .select(SELECT)
      .maybeSingle();
    if (error) return NextResponse.json({ error: `수정 실패: ${error.message}` }, { status: 500 });
    if (!data) return NextResponse.json({ error: "해당 그림을 찾을 수 없습니다." }, { status: 404 });

    invalidateAll();
    return NextResponse.json({ success: true, figure: toClientFigures(supabase, [data as FigureRow])[0] });
  } catch (err: any) {
    console.error("procedure-figures PATCH 오류:", err);
    return NextResponse.json({ error: err?.message || "그림 수정 중 오류가 발생했습니다." }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const auth = await requireAdmin(request);
    if (auth.error) return auth.error;
    const supabase = auth.supabase!;

    const body = await request.json();
    const id = cleanText(body?.id, 64);
    if (!id) return NextResponse.json({ error: "id 값이 필요합니다." }, { status: 400 });

    const { data: row, error: readError } = await supabase
      .from("procedure_figures")
      .select("id, image_path")
      .eq("id", id)
      .maybeSingle();
    if (readError) return NextResponse.json({ error: `조회 실패: ${readError.message}` }, { status: 500 });
    if (!row) return NextResponse.json({ error: "해당 그림을 찾을 수 없습니다." }, { status: 404 });

    const { error } = await supabase.from("procedure_figures").delete().eq("id", id);
    if (error) return NextResponse.json({ error: `삭제 실패: ${error.message}` }, { status: 500 });

    // 파일 삭제 실패는 그림 삭제 자체를 막지 않습니다.
    const { error: removeError } = await supabase.storage.from(FIGURE_BUCKET).remove([row.image_path]);
    if (removeError) console.error("그림 파일 삭제 실패:", removeError.message);

    invalidateAll();
    return NextResponse.json({ success: true });
  } catch (err: any) {
    console.error("procedure-figures DELETE 오류:", err);
    return NextResponse.json({ error: err?.message || "그림 삭제 중 오류가 발생했습니다." }, { status: 500 });
  }
}
