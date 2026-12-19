import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AUTH_COOKIE_NAME, verifySessionToken } from "@/lib/authSecurity";

// 화면에서 보낸 userId/userEmail은 위조할 수 있어 믿지 않습니다.
// 로그인 세션 쿠키(서명 검증)로 본인을 확인한 뒤, 관리자 여부만 DB에서 1번 확인합니다.
export async function verifyProcedureAdmin(
  supabase: SupabaseClient<any>,
  request: NextRequest
): Promise<boolean> {
  const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
  if (!token) return false;
  const session = verifySessionToken(token);
  if (!session) return false;

  const { data } = await supabase
    .from("app_users")
    .select("id, role, is_suspended")
    .eq("id", session.sub)
    .maybeSingle();

  const userRow = data as { role?: string; is_suspended?: boolean } | null;
  return Boolean(
    userRow &&
      !userRow.is_suspended &&
      String(userRow.role || "").trim().toUpperCase() === "ADMIN"
  );
}
