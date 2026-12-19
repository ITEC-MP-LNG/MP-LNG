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

    // Supabase는 한 번에 최대 1000행만 돌려주므로, 조각이 많아도 목록이 잘리지 않게 나누어 읽습니다.
    const rows: Array<{ doc_code?: string; doc_title?: string; is_active?: boolean }> = [];
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase
        .from("procedure_chunks")
        .select("doc_code, doc_title, is_active, created_at")
        .order("created_at", { ascending: false })
        .range(from, from + PAGE - 1);

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      rows.push(...((data || []) as typeof rows));
      if (!data || data.length < PAGE) break;
    }

    const grouped = new Map<
      string,
      { docCode: string; docTitle: string; activeCount: number; totalCount: number }
    >();

    for (const row of rows) {
      const code = String(row.doc_code || "");
      if (!code) continue;
      const existing = grouped.get(code) || {
        docCode: code,
        docTitle: String(row.doc_title || code),
        activeCount: 0,
        totalCount: 0,
      };
      existing.totalCount += 1;
      if (row.is_active) existing.activeCount += 1;
      if (row.doc_title) existing.docTitle = String(row.doc_title);
      grouped.set(code, existing);
    }

    return NextResponse.json({
      procedures: Array.from(grouped.values()),
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "절차서 목록 조회 중 오류가 발생했습니다." },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json();
    const { docCode, newTitle } = body || {};

    const supabase = getAdminClient();
    const isAdmin = await verifyAdmin(supabase, request);
    if (!isAdmin) {
      return NextResponse.json({ error: "관리자 권한이 필요합니다." }, { status: 403 });
    }

    if (!String(docCode || "").trim() || !String(newTitle || "").trim()) {
      return NextResponse.json(
        { error: "문서 코드와 새 절차서명을 모두 입력해 주세요." },
        { status: 400 }
      );
    }

    const { error } = await supabase
      .from("procedure_chunks")
      .update({ doc_title: String(newTitle).trim() })
      .eq("doc_code", String(docCode).trim());

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    invalidateProcedureCache();
    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "절차서명 변경 중 오류가 발생했습니다." },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const body = await request.json();
    const { docCode } = body || {};

    const supabase = getAdminClient();
    const isAdmin = await verifyAdmin(supabase, request);
    if (!isAdmin) {
      return NextResponse.json({ error: "관리자 권한이 필요합니다." }, { status: 403 });
    }

    if (!String(docCode || "").trim()) {
      return NextResponse.json({ error: "삭제할 문서 코드가 필요합니다." }, { status: 400 });
    }

    const { error } = await supabase
      .from("procedure_chunks")
      .delete()
      .eq("doc_code", String(docCode).trim());

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    invalidateProcedureCache();
    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "절차서 삭제 중 오류가 발생했습니다." },
      { status: 500 }
    );
  }
}
