import { NextResponse } from "next/server";
import { answerProcedureQuestion } from "@/lib/procedure-qa";
import { AUTH_COOKIE_NAME, verifySessionToken, getSupabaseAdmin } from "@/lib/authSecurity";
import { verifyProcedureAdmin } from "@/lib/procedure-auth";
import { PROCEDURE_AI_ADMIN_ONLY } from "@/lib/procedureAccess";
import { isRateLimited } from "@/lib/procedure-cache";

export const runtime = "nodejs";

export async function POST(request) {
  try {
    // 로그인한 사용자만 질문할 수 있습니다. (세션 쿠키 서명 확인만 하므로 DB 호출 없음)
    const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
    const session = token ? verifySessionToken(token) : null;
    if (!session) {
      return NextResponse.json(
        { error: "로그인이 필요합니다. 다시 로그인해 주세요." },
        { status: 401 }
      );
    }

    // 관리자 전용 기간에는 관리자 계정의 질문만 받습니다. (lib/procedureAccess.ts)
    if (PROCEDURE_AI_ADMIN_ONLY && !(await verifyProcedureAdmin(getSupabaseAdmin(), request))) {
      return NextResponse.json(
        { error: "절차서 AI는 현재 관리자만 사용할 수 있습니다." },
        { status: 403 }
      );
    }

    // 사용자별 분당 10회까지 (AI 무료 한도 보호)
    if (isRateLimited(`ask:${session.sub}`, 10, 60 * 1000)) {
      return NextResponse.json(
        { error: "질문이 너무 빠르게 반복되었습니다. 잠시 후 다시 시도해 주세요." },
        { status: 429 }
      );
    }

    const body = await request.json();
    const question = typeof body?.question === "string" ? body.question : "";
    const docCode =
      typeof body?.docCode === "string" && body.docCode.trim() ? body.docCode.trim() : null;
    const mode = body?.mode === "search" ? "search" : "ai";

    if (!question.trim()) {
      return NextResponse.json({ error: "question 값이 필요합니다." }, { status: 400 });
    }

    const result = await answerProcedureQuestion({ question, docCode, mode });
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    console.error("procedure-ask API 오류:", err);
    return NextResponse.json(
      { error: "절차서 질의 처리 중 오류가 발생했습니다." },
      { status: 500 }
    );
  }
}
