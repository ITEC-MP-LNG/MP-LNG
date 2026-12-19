import { NextRequest, NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { verifyProcedureAdmin as verifyAdmin } from "@/lib/procedure-auth";
import { invalidateProcedureCache } from "@/lib/procedure-cache";

export const runtime = "nodejs";

function getAdminClient(): SupabaseClient<any> {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error("서버 Supabase 환경변수가 설정되지 않았습니다.");
  }
  return createClient<any>(supabaseUrl, serviceRoleKey);
}

export async function GET(request: NextRequest) {
  try {
    const supabase = getAdminClient();
    const isAdmin = await verifyAdmin(supabase, request);
    if (!isAdmin) {
      return NextResponse.json({ error: "관리자 권한이 필요합니다." }, { status: 403 });
    }

    const { data, error } = await supabase
      .from("procedure_synonyms")
      .select("id, group_label, terms, is_active, created_at")
      .eq("is_active", true)
      .order("created_at", { ascending: false });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ synonyms: data || [] });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "동의어 목록 조회 중 오류가 발생했습니다." },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { groupLabel, rawTerms } = body || {};

    const supabase = getAdminClient();
    const isAdmin = await verifyAdmin(supabase, request);
    if (!isAdmin) {
      return NextResponse.json({ error: "관리자 권한이 필요합니다." }, { status: 403 });
    }

    const terms = String(rawTerms || "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);

    if (terms.length < 2) {
      return NextResponse.json(
        { error: "쉼표(,)로 구분해 최소 2개 이상의 동의어·약어를 입력해 주세요." },
        { status: 400 }
      );
    }

    const { data, error } = await supabase
      .from("procedure_synonyms")
      .insert({
        group_label: String(groupLabel || "").trim() || terms[0],
        terms,
        is_active: true,
      })
      .select("id, group_label, terms, is_active, created_at")
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    invalidateProcedureCache();
    return NextResponse.json({ success: true, item: data });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "동의어 저장 중 오류가 발생했습니다." },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const body = await request.json();
    const { id } = body || {};

    const supabase = getAdminClient();
    const isAdmin = await verifyAdmin(supabase, request);
    if (!isAdmin) {
      return NextResponse.json({ error: "관리자 권한이 필요합니다." }, { status: 403 });
    }

    if (!String(id || "").trim()) {
      return NextResponse.json({ error: "삭제할 동의어 ID가 필요합니다." }, { status: 400 });
    }

    const { error } = await supabase
      .from("procedure_synonyms")
      .delete()
      .eq("id", String(id).trim());

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    invalidateProcedureCache();
    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "동의어 삭제 중 오류가 발생했습니다." },
      { status: 500 }
    );
  }
}
