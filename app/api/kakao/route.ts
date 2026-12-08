import { NextResponse } from "next/server";
import { createHash } from "crypto";
import { getSupabaseAdmin } from "@/lib/authSecurity";
import webpush from "web-push";



function kakaoResponse(
  text: string,
  quickReplies?: { label: string; action: "message"; messageText: string }[],
  imageUrl?: string
) {
  return NextResponse.json({
    version: "2.0",
    template: {
      outputs: [
        ...(imageUrl
          ? [{
              simpleImage: {
                imageUrl,
                altText: "사내 차량 제한속도 및 안전운전 안내"
              }
            }]
          : []),
        { simpleText: { text } }
      ],
      quickReplies: quickReplies ?? [
        { label: "오늘 업무", action: "message", messageText: "오늘 업무" },
        { label: "이번주 일정", action: "message", messageText: "이번주 이벤트" },
        { label: "자재 재고", action: "message", messageText: "세척제 남은 수량" },
        { label: "사용 예시", action: "message", messageText: "사용 예시" },
      ],
    },
  });
}


// 차량 등록 자연어 분석
function normalizeVehicleText(value: string) {
  return value.replace(/\s/g, "").toLowerCase();
}

// 카카오톡 입력은 띄어쓰기와 대소문자 차이를 무시
function normalizeKakaoInput(value: string) {
  return value.replace(/\s+/g, "").toLowerCase();
}


// 자재 명령은 차량 등록보다 먼저 분류합니다.
function isMaterialIntent(utterance: string) {
  const text = normalizeVehicleText(utterance);
  return /(재고|남은수량|보유수량|수량|입고|반출|불출|세척제|현상제|압력계|압력게이지|기자재|소모성|교정|vbt|mat[-_]?\d+)/i.test(text);
}

// 차량 사용 등록 요청인지 확인: '사용'이라는 단어만으로 차량 등록을 시작하지 않습니다.
function isVehicleRegistrationIntent(utterance: string) {
  const text = normalizeVehicleText(utterance);
  if (isMaterialIntent(utterance)) return false;
  if (text.includes("주차") && !text.includes("주차장")) return false;

  const explicitVehicleCommand = /(차량사용등록|차량등록|차량이용|차량사용|차량신청|차량예약|차량배정|차량을|내차량|차량선택|차쓸게|차이용|배차해줘|배차할게)/.test(text);
  const vehicleName = /(스타리아|포터|카니발|봉고|쏠라티|렉스턴|스타렉스)/.test(text);
  const vehicleAction = /(사용|사용중|이용|등록|신청|예약|탈거야|탈게|타고|타고가|타고갈|타고와|타서|타려고|타면|운전|운행|몰고|몰아서|빌릴|빌려|가져갈|배차|출발|이동|인원수송|사람수송|주유|정비|점검|수리|납품|회의|미팅|안전교육|외업|사외|출장|주차)/.test(text);
  return explicitVehicleCommand || (vehicleName && vehicleAction);
}


function parseVehicleNaturalLanguage(
  utterance: string,
  vehicleList: { id: string; vehicle_number: string }[],
  appUserNames: string[] = []
) {
  const text = utterance.trim();
  const normalizedText = normalizeVehicleText(text);

  const escapeRegExp = (value: string) =>
    value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  // 1. 등록된 차량 찾기
  const matchedVehicle = vehicleList.find((vehicle) =>
    normalizedText.includes(normalizeVehicleText(vehicle.vehicle_number))
  );

  let workingText = text;

  if (matchedVehicle) {
    workingText = workingText.replace(
      new RegExp(escapeRegExp(matchedVehicle.vehicle_number), "gi"),
      " "
    );
  }

  // 2. 동승자 추출: app_users에 등록된 직원 이름은 위치와 관계없이 동승자로 처리
  let companions: string[] | null = null;

  const matchedAppUserNames = appUserNames.filter((name) => {
    if (!name || name === "퇴사자") return false;
    const escapedName = escapeRegExp(name.trim());
    return new RegExp(`(^|[\\s,，、])${escapedName}(?=$|[\\s,，、])`, "i").test(workingText);
  });

  if (matchedAppUserNames.length > 0) {
    companions = [...new Set(matchedAppUserNames)];
    for (const name of matchedAppUserNames) {
      workingText = workingText.replace(
        new RegExp(`(^|[\\s,，、])${escapeRegExp(name)}(?=$|[\\s,，、])`, "i"),
        " "
      );
    }
  }

  const noCompanionPattern =
    /(?:동승자(?:는|가|없이|:)?\s*)?(?:없음|없어|없습니다|혼자)(?:입니다|야|예요)?/;

  const explicitCompanion = workingText.match(
    /동승자(?:는|가|:)\s*([가-힣A-Za-z0-9]+(?:\s*[,，、]\s*[가-힣A-Za-z0-9]+)*)/
  );

  const naturalCompanion = workingText.match(
    /([가-힣A-Za-z0-9]+(?:\s*[,，、]\s*[가-힣A-Za-z0-9]+)*)\s*(?:이랑|랑|하고|과|와)(?:\s*함께)?/
  );

  if (noCompanionPattern.test(workingText)) {
    companions = [];
    workingText = workingText.replace(noCompanionPattern, " ");
  } else if (companions === null && explicitCompanion) {
    companions = explicitCompanion[1]
      .split(/[,，、]\s*/)
      .map((name) => name.trim())
      .filter(Boolean);

    workingText = workingText.replace(explicitCompanion[0], " ");
  } else if (companions === null && naturalCompanion) {
    companions = naturalCompanion[1]
      .split(/[,，、]\s*/)
      .map((name) => name.trim())
      .filter(Boolean);

    workingText = workingText.replace(naturalCompanion[0], " ");
  }

  // 3. 사용 목적 키워드
  const purposePatterns = [
    { pattern: /출장/i, value: "출장" },
    { pattern: /정비/i, value: "정비" },
    { pattern: /사외업무/i, value: "사외업무" },
    { pattern: /주유/i, value: "주유" },
    { pattern: /자재\s*이동|자재이동|자재\s*운반|자재운반/i, value: "자재이동" },
    { pattern: /공구\s*운반|공구운반/i, value: "공구운반" },
    { pattern: /현대\s*안전교육(?:\s*관련)?/i, value: "현대 안전교육" },
    { pattern: /주차/i, value: "주차" },
    { pattern: /점검/i, value: "점검" },
    { pattern: /수리/i, value: "수리" },
    { pattern: /납품/i, value: "납품" },
    { pattern: /회의/i, value: "회의" },
    { pattern: /미팅/i, value: "미팅" },
  ];

  let purpose: string | null = null;
  let purposeMatch: RegExpMatchArray | null = null;

  for (const item of purposePatterns) {
    const match = text.match(item.pattern);
    if (match) {
      purpose = item.value;
      purposeMatch = match;
      break;
    }
  }

  // 4. 목적지 추출
  let destination: string | null = null;

  const explicitDestination = text.match(
    /목적지(?:는|가|:)\s*([^,.!?\n]+)/
  );

  const destinationPatterns = [
    /([0-9A-Za-z가-힣]+\s*주차장)/,
    /([0-9A-Za-z가-힣]+안벽)/,
    /([0-9A-Za-z가-힣]+돌핀)/,
    /([0-9A-Za-z가-힣]+창고)/,
    /([0-9A-Za-z가-힣]+현장)/,
    /([0-9A-Za-z가-힣]+공장)/,
    /([0-9A-Za-z가-힣]+사무실)/,
    /([0-9A-Za-z가-힣]*\d+관)/,
    /\b(\d{3,5})\b/,
    /(외부)/,
    /(울산|부산|서울)/,
  ];

  if (explicitDestination) {
    destination = explicitDestination[1].trim();
  } else {
    for (const pattern of destinationPatterns) {
      const match = text.match(pattern);
      if (match) {
        destination = match[1].trim();
        break;
      }
    }
  }

  // 목적지에서 용도 키워드가 포함된 경우 목적지에서 제외
  if (purpose && destination && destination.includes(purpose)) {
    destination = null;
  }

  // 5. 목적지와 용도 제거
  if (destination) {
    workingText = workingText.replace(
      new RegExp(escapeRegExp(destination) + "\\s*(?:에|으로|로)?", "gi"),
      " "
    );
  }

  if (purposeMatch) {
    workingText = workingText.replace(purposeMatch[0], " ");
  }

  workingText = workingText
    .replace(/외업|외부|관련|사용중|사용|이용|운행|운전|타고|타고가|타고갈|몰고/gi, " ")
    .replace(/동승자(?:는|가|:)?/g, " ")
    .replace(/[,.!?→\-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // 6. 목적 표현을 찾지 못했을 때 남은 문장을 목적 후보로 사용
  if (!purpose && workingText) {
    purpose = workingText;
  }

  // 7. 불명확한 목적지 제거
  if (
    destination &&
    /^(저기|여기|거기|그곳|저쪽|이쪽)$/.test(destination.replace(/\s/g, ""))
  ) {
    destination = null;
  }

  const wantsRegistration =
    /(등록|사용|이용|탈게|타고|운전|운행|빌릴|자재이동|자재운반|공구운반|주유|안전교육|외업|사외업무|출장|정비|주차)/.test(
      normalizedText
    );

  return {
    vehicle: matchedVehicle ?? null,
    destination,
    purpose,
    // 입력에 직원 이름이 없으면 동승자 없음으로 확정
    companions: companions ?? [],
    wantsRegistration,
  };
}



function getKoreaDate() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}


function shiftDate(dateText: string, days: number) {
  const d = new Date(`${dateText}T12:00:00+09:00`);
  d.setDate(d.getDate() + days);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

const START_SAFETY_ITEMS = [
  "안전 관련 사진(허가서, 레일거치 신고서)을 안전 관리자에게 전송 확인",
  "안전벨트 후크 상태 점검 확인",
  "안전줄 상태 점검 확인",
  "개인 안전보호구(보안경, 마스크 등) 착용 확인",
];
const FINISH_SAFETY_ITEMS = ["정리 정돈은 하셨나요?", "사용한 장비 재확인 하셨나요?"];

function isAdminRole(role: string | null | undefined) {
  return ["TOP_ADMIN", "SUPER_ADMIN", "WORK_ADMIN", "ADMIN", "최고 관리자", "총 관리자", "업무 관리자", "관리자"].includes(String(role || ""));
}
function cleanText(value: unknown) { return String(value ?? "").trim(); }
function normalized(value: unknown) { return cleanText(value).replace(/\s+/g, "").toLowerCase(); }
function nameList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => cleanText(v)).filter(Boolean);
  if (typeof value === "string") return value.split(/[,，、]/).map((v) => v.trim()).filter(Boolean);
  return [];
}
function taskAssignedTo(task: any, name: string): boolean {
  const target = normalized(name);
  const assigned = [
    ...nameList(task?.assigned_names), ...nameList(task?.day_workers),
    ...nameList(task?.evening_workers), ...nameList(task?.night_workers),
    cleanText(task?.assigned_name),
  ].filter(Boolean);
  return assigned.some((v) => normalized(v) === target);
}
function scheduleSearchText(row: any): string {
  const searchableKeys = Object.keys(row || {}).filter((key) => !/(^id$|_date$|^date$|created_at|updated_at|time_slot)/i.test(key));
  return normalized(searchableKeys.map((key) => {
    const value = row[key];
    return Array.isArray(value) ? value.join(" ") : String(value ?? "");
  }).join(" "));
}

export async function POST(request: Request) {
  try {
    const rawBody = await request.text();
    const body = JSON.parse(rawBody);

    const user = body?.userRequest?.user;
    const bot = body?.bot;
    const utterance = String(body?.userRequest?.utterance ?? "").trim();

    const kakaoUserId = user?.id;
    const botId = bot?.id;

    if (!kakaoUserId || !botId) {
      return kakaoResponse("카카오 사용자 정보를 확인할 수 없습니다.");
    }

    const supabase = getSupabaseAdmin();

    // 8자리 연결 코드 처리
    if (/^\d{8}$/.test(utterance)) {
      const codeHash = createHash("sha256")
        .update(utterance)
        .digest("hex");

      const { data, error } = await supabase.rpc(
        "connect_kakao_user",
        {
          p_code_hash: codeHash,
          p_bot_id: String(botId),
          p_kakao_user_id: String(kakaoUserId),
        }
      );

      if (error) {
        console.error("[Kakao 연결 오류]", error);
        return kakaoResponse("계정 연결 중 오류가 발생했습니다. 다시 시도해 주세요.");
      }

      if (data === "linked") {
        return kakaoResponse(
          "통합현장관리 계정과 카카오톡 계정이 정상적으로 연결되었습니다! 🎉"
        );
      }

      if (data === "already_linked") {
        return kakaoResponse(
          "이미 연결된 카카오 계정 또는 직원 계정입니다. 관리자에게 문의해 주세요."
        );
      }

      return kakaoResponse(
        "연결 코드가 올바르지 않거나 만료되었습니다. 새 코드를 발급해 주세요."
      );
    }

    // 연결된 직원 계정 확인
    const { data: link, error: linkError } = await supabase
      .from("kakao_user_links")
      .select("employee_id")
      .eq("bot_id", String(botId))
      .eq("kakao_user_id", String(kakaoUserId))
      .maybeSingle();

    if (linkError) {
      console.error("[Kakao 연결 조회 오류]", linkError);
      return kakaoResponse("계정 확인 중 오류가 발생했습니다.");
    }

    if (!link) {
      return kakaoResponse(
        "통합현장관리 계정이 연결되지 않았습니다. 먼저 계정 연결을 진행해 주세요."
      );
    }

    // 직원 이름 확인
    const { data: employee, error: employeeError } = await supabase
      .from("app_users")
      .select("id, name, department, role, yard_cert_details")
      .eq("id", link.employee_id)
      .maybeSingle();

    if (employeeError || !employee || employee.department === "퇴사자") {
      return kakaoResponse("직원 계정을 확인할 수 없습니다.");
    }

    const normalizedInput = normalizeKakaoInput(utterance);

    // 업무 상태변경 대화 세션 확인 (차량 등록 세션과 분리)
    const { data: workSession, error: workSessionError } = await supabase
      .from("kakao_work_sessions")
      .select("id, step, session_data, expires_at")
      .eq("bot_id", String(botId))
      .eq("kakao_user_id", String(kakaoUserId))
      .maybeSingle();

    if (workSessionError) {
      console.error("[Kakao 업무 세션 조회 오류]", workSessionError);
      return kakaoResponse("업무 처리 진행 정보를 확인하지 못했습니다.");
    }

    let activeWorkSession = workSession;
    if (activeWorkSession && new Date(activeWorkSession.expires_at).getTime() <= Date.now()) {
      await supabase.from("kakao_work_sessions").delete().eq("id", activeWorkSession.id);
      activeWorkSession = null;
    }

    if (activeWorkSession && (normalizedInput.includes("취소") || ["취소", "업무취소", "상태변경취소"].includes(normalizedInput))) {
      const { error } = await supabase.from("kakao_work_sessions").delete().eq("id", activeWorkSession.id);
      if (error) {
        console.error("[Kakao 업무 처리 취소 오류]", error);
        return kakaoResponse("업무 처리를 취소하지 못했습니다.");
      }
      return kakaoResponse("업무 상태변경을 취소했습니다.");
    }

    // 앱과 동일한 안전확인 항목을 안내하고, 직원의 확인 응답 후 확인 이력을 저장합니다.
    {}
    if (activeWorkSession?.step === "safety_confirm") {
      const data = activeWorkSession.session_data || {};
      const items: string[] = data.action === "start" ? START_SAFETY_ITEMS : FINISH_SAFETY_ITEMS;
      const accepted = ["안전확인완료", "전부확인", "모두확인", "확인완료", "확인", "동의", "네", "예"].includes(normalizedInput);
      if (!accepted) {
        return kakaoResponse(`아래 항목을 모두 직접 확인한 뒤 '안전확인 완료'라고 입력해주세요.\n\n${items.map((item, i) => `${i + 1}. ${item}`).join("\n")}\n\n취소하려면 '취소'라고 입력해주세요.`, [
          { label: "안전확인 완료", action: "message", messageText: "안전확인 완료" },
          { label: "취소", action: "message", messageText: "취소" }
        ]);
      }
      const taskIds: string[] = data.task_ids || [];
      if (!taskIds.length) return kakaoResponse("대상 업무 정보가 없어 상태를 변경할 수 없습니다. 다시 요청해주세요.");
      const { data: taskRows, error: taskReadError } = await supabase.from("tasks")
        .select("*")
        .in("id", taskIds).eq("task_type", "DAILY");
      if (taskReadError || !taskRows?.length) return kakaoResponse("업무 상태를 다시 확인하지 못했습니다. 다시 요청해주세요.");
      const expected = data.action === "start" ? "PENDING" : "IN_PROGRESS";
      const validRows = taskRows.filter((row: any) => row.status === expected && taskAssignedTo(row, employee.name));
      if (!validRows.length) {
        await supabase.from("kakao_work_sessions").delete().eq("id", activeWorkSession.id);
        return kakaoResponse("해당 시간대 업무 상태가 이미 변경되었거나 담당 업무가 아닙니다. 오늘 업무를 다시 조회해주세요.");
      }
      const confirmationType = data.action === "start" ? "START" : "FINISH";

      // 시작 확인: 본인의 확인 기록 중복 저장 방지
      if (data.action === "start") {
        const validTaskIds = validRows.map((r: any) => r.id);

        const { data: existingMyConfirmations, error: myConfirmError } = await supabase
          .from("task_safety_confirmations")
          .select("task_id")
          .in("task_id", validTaskIds)
          .eq("user_id", String(employee.id))
          .eq("confirmation_type", "START");

        if (myConfirmError) {
          console.error("[Kakao 시작 안전확인 조회 오류]", myConfirmError);
          return kakaoResponse("안전확인 내역을 확인하지 못했습니다. 다시 시도해주세요.");
        }

        const alreadyConfirmed = new Set((existingMyConfirmations || []).map((r: any) => String(r.task_id)));

        const confirmationRows = validRows
          .filter((row: any) => !alreadyConfirmed.has(String(row.id)))
          .map((row: any) => ({
            task_id: row.id,
            user_id: String(employee.id),
            user_name: employee.name,
            confirmation_type: "START",
            checked_items: START_SAFETY_ITEMS,
            photo_paths: [],
          }));

        if (confirmationRows.length) {
          const { error: confirmationError } = await supabase
            .from("task_safety_confirmations")
            .insert(confirmationRows);

          if (confirmationError) {
            console.error("[Kakao 시작 안전확인 저장 오류]", confirmationError);
            return kakaoResponse("안전확인 내역을 저장하지 못했습니다. 잠시 후 다시 시도해주세요.");
          }
        }

        // task_status_consents를 사용해 시작 동의를 업무별/직원별로 기록하고 전원 동의 여부를 확인합니다.
        const assignedNamesByTask = new Map<string, string[]>();
        const allAssignedNames = new Set<string>();
        for (const row of validRows as any[]) {
          const names = [...new Set([
            ...nameList(row.assigned_names), ...nameList(row.day_workers),
            ...nameList(row.evening_workers), ...nameList(row.night_workers), cleanText(row.assigned_name),
          ].filter(Boolean))];
          assignedNamesByTask.set(String(row.id), names);
          names.forEach(name => allAssignedNames.add(name));
        }
        const { data: assignedUsers, error: assignedUsersError } = await supabase
          .from("app_users").select("id, name").in("name", [...allAssignedNames]);
        if (assignedUsersError || !assignedUsers?.length) {
          console.error("[Kakao 시작 동의 대상 직원 조회 오류]", assignedUsersError);
          return kakaoResponse("담당자 동의 대상 정보를 확인하지 못했습니다.");
        }
        const userByName = new Map((assignedUsers || []).map((u: any) => [normalized(u.name), String(u.id)]));
        const myConsentRows = validRows.filter((row: any) => (assignedNamesByTask.get(String(row.id)) || []).some(n => normalized(n) === normalized(employee.name)))
          .map((row: any) => ({ task_id: row.id, target_status: "IN_PROGRESS", user_id: String(employee.id), user_name: employee.name }));
        if (myConsentRows.length) {
          const { error: consentSaveError } = await supabase.from("task_status_consents")
            .upsert(myConsentRows, { onConflict: "task_id,target_status,user_id" });
          if (consentSaveError) {
            console.error("[Kakao 시작 동의 저장 오류]", consentSaveError);
            return kakaoResponse("시작 동의를 저장하지 못했습니다. 다시 시도해주세요.");
          }
        }
        const { data: consentRows, error: consentReadError } = await supabase.from("task_status_consents")
          .select("task_id, target_status, user_id, user_name")
          .in("task_id", validRows.map((r: any) => r.id)).eq("target_status", "IN_PROGRESS");
        if (consentReadError) {
          console.error("[Kakao 시작 동의 조회 오류]", consentReadError);
          return kakaoResponse("전체 시작 동의 현황을 확인하지 못했습니다.");
        }
        const consentedByTask = new Map<string, Set<string>>();
        for (const c of consentRows || []) {
          const tid = String((c as any).task_id);
          if (!consentedByTask.has(tid)) consentedByTask.set(tid, new Set());
          consentedByTask.get(tid)!.add(String((c as any).user_id));
        }
        const pendingNames = new Set<string>();
        const readyTaskIds: string[] = [];
        for (const row of validRows as any[]) {
          const assigned = assignedNamesByTask.get(String(row.id)) || [];
          const ids = assigned.map(n => userByName.get(normalized(n))).filter(Boolean) as string[];
          const consented = consentedByTask.get(String(row.id)) || new Set<string>();
          const missing = assigned.filter(name => { const uid = userByName.get(normalized(name)); return !uid || !consented.has(String(uid)); });
          if (assigned.length > 0 && missing.length === 0) readyTaskIds.push(String(row.id));
          else missing.forEach(name => pendingNames.add(name));
        }
        // 동의가 완료된 업무만 상태 변경합니다.
        if (readyTaskIds.length) {
          const { error: updateError } = await supabase.from("tasks")
            .update({ status: "IN_PROGRESS" }).in("id", readyTaskIds).eq("status", "PENDING");
          if (updateError) {
            console.error("[Kakao 업무 시작 상태변경 오류]", updateError);
            return kakaoResponse("동의는 저장했지만 업무 상태 변경에 실패했습니다. 관리자에게 문의해주세요.");
          }
        }

        // 미확인 직원에게 기존 PWA 푸시 발송
        if (pendingNames.size > 0) {
          const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
          const privateKey = process.env.VAPID_PRIVATE_KEY;
          const subject = process.env.VAPID_SUBJECT;

          if (publicKey && privateKey && subject) {
            try {
              webpush.setVapidDetails(subject, publicKey, privateKey);

              const { data: pendingUsers, error: userReadError } = await supabase
                .from("app_users")
                .select("id, name")
                .in("name", [...pendingNames]);

              if (!userReadError && pendingUsers?.length) {
                const pendingUserIds = pendingUsers.map((u: any) => String(u.id));

                const { data: subscriptions, error: subscriptionError } = await supabase
                  .from("push_subscriptions")
                  .select("user_id, endpoint, p256dh, auth")
                  .in("user_id", pendingUserIds);

                if (!subscriptionError && subscriptions?.length) {
                  const userNameById = new Map(
                    pendingUsers.map((u: any) => [String(u.id), u.name])
                  );

                  await Promise.all(
                    subscriptions.map(async (subscription: any) => {
                      try {
                        await webpush.sendNotification(
                          {
                            endpoint: subscription.endpoint,
                            keys: {
                              p256dh: subscription.p256dh,
                              auth: subscription.auth,
                            },
                          },
                          JSON.stringify({
                            title: "통합 현장 관리",
                            body: `${userNameById.get(String(subscription.user_id)) || "직원"}님, 카카오톡에서 업무 시작 안전확인을 해주세요.`,
                            url: "/",
                            tag: "kakao-start-safety",
                          })
                        );
                      } catch (pushError) {
                        console.error("[Kakao 시작 안전확인 푸시 오류]", pushError);
                      }
                    })
                  );
                }
              }
            } catch (pushSetupError) {
              console.error("[Kakao PWA 푸시 설정 오류]", pushSetupError);
            }
          }
        }

        await supabase
          .from("kakao_work_sessions")
          .delete()
          .eq("id", activeWorkSession.id);

        if (pendingNames.size === 0) {
          return kakaoResponse(`✅ ${data.time_slot} 업무 담당자 전원 안전확인 완료!\n업무를 '진행중'으로 변경했습니다.`);
        }

        return kakaoResponse(
          `✅ ${employee.name}님의 시작 안전확인이 저장되었습니다.\n\n` +
          `아직 확인하지 않은 담당자: ${[...pendingNames].join(", ")}\n\n` +
          `전원 확인 완료 후 업무가 자동으로 '진행중'으로 변경됩니다.`
        );
      }

      // 완료 상태 변경도 task_status_consents에서 담당자 전원 동의를 확인합니다.
      const finishAssignedNames = new Set<string>();
      for (const row of validRows as any[]) {
        [...new Set([...nameList(row.assigned_names), ...nameList(row.day_workers),
          ...nameList(row.evening_workers), ...nameList(row.night_workers), cleanText(row.assigned_name)].filter(Boolean))]
          .forEach(name => finishAssignedNames.add(name));
      }
      const { data: finishUsers, error: finishUsersError } = await supabase.from("app_users")
        .select("id, name").in("name", [...finishAssignedNames]);
      if (finishUsersError || !finishUsers?.length) {
        console.error("[Kakao 완료 동의 대상 직원 조회 오류]", finishUsersError);
        return kakaoResponse("완료 동의 대상 정보를 확인하지 못했습니다.");
      }
      const finishUserByName = new Map((finishUsers || []).map((u: any) => [normalized(u.name), String(u.id)]));
      const myFinishConsents = validRows.filter((row: any) => [...nameList(row.assigned_names), ...nameList(row.day_workers),
        ...nameList(row.evening_workers), ...nameList(row.night_workers), cleanText(row.assigned_name)]
        .filter(Boolean).some(n => normalized(n) === normalized(employee.name)))
        .map((row: any) => ({ task_id: row.id, target_status: "COMPLETED", user_id: String(employee.id), user_name: employee.name }));
      if (myFinishConsents.length) {
        const { error: finishConsentSaveError } = await supabase.from("task_status_consents")
          .upsert(myFinishConsents, { onConflict: "task_id,target_status,user_id" });
        if (finishConsentSaveError) {
          console.error("[Kakao 완료 동의 저장 오류]", finishConsentSaveError);
          return kakaoResponse("완료 동의를 저장하지 못했습니다. 다시 시도해주세요.");
        }
      }
      const { data: finishConsentRows, error: finishConsentReadError } = await supabase.from("task_status_consents")
        .select("task_id, user_id, user_name").in("task_id", validRows.map((r: any) => r.id)).eq("target_status", "COMPLETED");
      if (finishConsentReadError) {
        console.error("[Kakao 완료 동의 조회 오류]", finishConsentReadError);
        return kakaoResponse("전체 완료 동의 현황을 확인하지 못했습니다.");
      }
      const finishConsentMap = new Map<string, Set<string>>();
      for (const c of finishConsentRows || []) {
        const tid = String((c as any).task_id);
        if (!finishConsentMap.has(tid)) finishConsentMap.set(tid, new Set());
        finishConsentMap.get(tid)!.add(String((c as any).user_id));
      }
      const finishMissing = new Set<string>();
      for (const row of validRows as any[]) {
        const names = [...new Set([...nameList(row.assigned_names), ...nameList(row.day_workers),
          ...nameList(row.evening_workers), ...nameList(row.night_workers), cleanText(row.assigned_name)].filter(Boolean))];
        const consented = finishConsentMap.get(String(row.id)) || new Set<string>();
        names.forEach((name: string) => { const uid = finishUserByName.get(normalized(name)); if (!uid || !consented.has(String(uid))) finishMissing.add(name); });
      }
      if (finishMissing.size) {
        await supabase.from("kakao_work_sessions").delete().eq("id", activeWorkSession.id);
        return kakaoResponse(`✅ ${employee.name}님의 완료 동의가 저장되었습니다.\n\n아직 완료 동의하지 않은 담당자: ${[...finishMissing].join(", ")}\n\n전원 동의 후 다시 업무 종료를 요청해주세요.`);
      }

      // 업무 종료: 기존 종료 안전확인 저장 및 비고 입력 흐름 유지
      const confirmationRows = validRows.map((row: any) => ({
        task_id: row.id,
        user_id: String(employee.id),
        user_name: employee.name,
        confirmation_type: "FINISH",
        checked_items: FINISH_SAFETY_ITEMS,
        photo_paths: [],
      }));

      const { error: confirmationError } = await supabase
        .from("task_safety_confirmations")
        .insert(confirmationRows);

      if (confirmationError) {
        console.error("[Kakao 종료 안전확인 저장 오류]", confirmationError);
        return kakaoResponse("안전확인 내역을 저장하지 못했습니다. 잠시 후 다시 시도해주세요.");
      }

      const { error } = await supabase
        .from("kakao_work_sessions")
        .update({
          step: "completion_note",
          session_data: { ...data, task_ids: validRows.map((r: any) => r.id) },
          expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", activeWorkSession.id);

      if (error) return kakaoResponse("완료 비고 입력 단계로 넘어가지 못했습니다.");

      return kakaoResponse("📝 업무 종료 전 안전확인이 저장되었습니다.\n특이사항 또는 비고를 입력해주세요. 특이사항이 없으면 반드시 '없음'이라고 입력해주세요.");
    }

    if (activeWorkSession?.step === "completion_note") {
      const data = activeWorkSession.session_data || {};
      const note = utterance.trim();
      if (!note) return kakaoResponse("특이사항을 입력해주세요. 없으면 '없음'이라고 입력해주세요.");
      const taskIds: string[] = data.task_ids || [];
      const { data: completedRows, error: completeError } = await supabase.from("tasks")
        .update({ status: "COMPLETED", remarks: note, completion_pending_review: true, completed_by_id: null, completed_by_name: null, completed_at: null })
        .in("id", taskIds).eq("task_type", "DAILY").eq("status", "IN_PROGRESS").select("id");
      if (completeError) {
        console.error("[Kakao 업무 완료 상태변경 오류]", completeError);
        return kakaoResponse("완료 상태를 저장하지 못했습니다. 관리자에게 문의해주세요.");
      }
      if (!completedRows?.length) {
        await supabase.from("kakao_work_sessions").delete().eq("id", activeWorkSession.id);
        return kakaoResponse("진행중 상태인 업무가 없어 완료로 변경하지 않았습니다. 오늘 업무를 다시 확인해주세요.");
      }
      await supabase.from("kakao_work_sessions").delete().eq("id", activeWorkSession.id);
      return kakaoResponse(`✅ ${data.time_slot} 업무 ${completedRows.length}건을 '완료'로 변경했습니다.\n관리자 최종확인 대기 상태입니다.\n비고: ${note}`);
    }

    // 사용 예시: 하단 버튼과 동일하게 안내
    if (normalizedInput.includes("사용예시") || normalizedInput === "예시") {
      return kakaoResponse(
        "📌 통합현장관리 챗봇 사용 예시\n\n" +
        "[업무현황]\n• 오늘 업무 / 오늘 일 / 오늘 내 업무\n• 홍길동 업무\n• 오전 업무 시작 / 오후 업무 시작 / 종일 업무 시작\n• 오전 업무 종료 / 오후 업무 종료 / 종일 업무 종료\n• 오늘 완료 업무 / 완료 업무\n\n" +
        "[자재확인]\n• 세척제 남은 수량\n• 기자재 교정\n• 기자재 압력게이지 VBT 입고 10개\n• 소모성 세척제 20캔, 현상제 30캔 입고\n• 세척제 10캔 반출, 8238 사용\n\n" +
        "[이벤트확인]\n• 8293 DWT\n• 이번주 이벤트 / 금주 이벤트\n• 8209 호선이동\n• 이번주 교육일정 / 금주 교육일정\n\n" +
        "[차량사용]\n• 스타리아1 부산 출장 보고서\n• 스타리아1 사외업무\n• 스타리아1 주유\n• 외업3관 주차\n\n띄어쓰기는 입력 시 무시됩니다."
      );
    }

    // 카카오 차량 등록 진행 상태 확인
    const { data: savedVehicleSession, error: sessionError } = await supabase
      .from("kakao_vehicle_sessions")
      .select("id, step, session_data, expires_at")
      .eq("bot_id", String(botId))
      .eq("kakao_user_id", String(kakaoUserId))
      .maybeSingle();

    if (sessionError) {
      console.error("[Kakao 차량 세션 조회 오류]", sessionError);
      return kakaoResponse("차량 등록 진행 정보를 확인하지 못했습니다. 잠시 후 다시 시도해주세요.");
    }

    let vehicleSession = savedVehicleSession;


    // 차량 등록 취소는 어떤 입력 단계보다 먼저 처리
    const normalizedCancelText = normalizeVehicleText(utterance);
    const isVehicleCancelCommand = ["차량등록취소", "등록취소", "취소"].includes(normalizedCancelText);

    if (isVehicleCancelCommand && vehicleSession) {
      if (vehicleSession) {
        const { error: cancelError } = await supabase
          .from("kakao_vehicle_sessions")
          .delete()
          .eq("id", vehicleSession.id);

        if (cancelError) {
          console.error("[Kakao 차량 등록 취소 오류]", cancelError);
          return kakaoResponse("차량 등록 취소에 실패했습니다. 다시 시도해주세요.");
        }
      }

      return kakaoResponse("차량 등록을 취소했습니다.");
    }

    if (isVehicleCancelCommand) {
      return kakaoResponse("진행 중인 차량 등록이 없습니다.");
    }

    // 자재 명령이 차량 등록 대화 중 입력되면 차량 세션을 정리하고 자재 처리로 넘깁니다.
    if (vehicleSession && isMaterialIntent(utterance)) {
      const { error: materialSessionDeleteError } = await supabase
        .from("kakao_vehicle_sessions")
        .delete()
        .eq("id", vehicleSession.id);
      if (materialSessionDeleteError) {
        console.error("[Kakao 자재 명령 전 차량 세션 정리 오류]", materialSessionDeleteError);
        return kakaoResponse("이전 차량 등록 정보를 정리하지 못했습니다. 차량 등록을 취소한 뒤 자재 명령을 다시 입력해주세요.");
      }
      vehicleSession = null;
    }

    // 30분이 지난 세션은 자동 만료 처리
    if (
      vehicleSession &&
      new Date(vehicleSession.expires_at).getTime() <= Date.now()
    ) {
      await supabase
        .from("kakao_vehicle_sessions")
        .delete()
        .eq("id", vehicleSession.id);

      vehicleSession = null;

    }

// 주차 명령은 진행 중인 차량 등록 세션보다 먼저 처리
const normalizedParkingText = normalizeVehicleText(utterance);
const isParkingCommand =
  normalizedParkingText.includes("주차") &&
  !normalizedParkingText.includes("주차장");

if (isParkingCommand) {
  const { data: myUsage, error: myUsageError } = await supabase
    .from("work_vehicle_usage")
    .select("id, vehicle_number, user_id, user_name, used_at, is_parked")
    .eq("user_id", employee.id)
    .eq("is_parked", false)
    .lte("used_at", new Date().toISOString())
    .order("used_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (myUsageError) {
    console.error("[Kakao 주차완료 조회 오류]", myUsageError);
    return kakaoResponse("차량 사용 기록을 조회하지 못했습니다.");
  }

  if (!myUsage) {
    return kakaoResponse("현재 주차완료 처리할 본인의 차량 사용 기록이 없습니다.");
  }

  // 차량명과 주차 명령어를 제외하고, 주차 앞뒤의 나머지 문구를 위치로 사용
  let parkingLocation = utterance.replace(/\s+/g, "");
  const vehicleNumber = String(myUsage.vehicle_number || "").replace(/\s+/g, "");
  if (vehicleNumber) {
    parkingLocation = parkingLocation.replace(
      new RegExp(vehicleNumber.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"),
      ""
    );
  }

  parkingLocation = parkingLocation
    .replace(/주차완료|주차해주세요|주차해줘|주차해|주차|내차량|내차|완료|해주세요|해줘|해|했어요|했습니다|했어|해요|처리|부탁합니다|부탁해요|부탁|좀/gi, "")
    .replace(/[,.!?]/g, "")
    .trim();

  const finalParkingLocation = parkingLocation || "미작성";

  const { error: parkingError } = await supabase
    .from("work_vehicle_usage")
    .update({
      is_parked: true,
      parking_remarks: finalParkingLocation,
      parking_updated_by_id: employee.id,
      parking_updated_by_name: employee.name,
      updated_at: new Date().toISOString()
    })
    .eq("id", myUsage.id);

  if (parkingError) {
    console.error("[Kakao 주차완료 저장 오류]", parkingError);
    return kakaoResponse("주차완료 처리에 실패했습니다.");
  }

  // 주차 처리 후 남아 있던 차량 선택 세션이 다음 입력을 가로채지 않도록 정리
  if (vehicleSession?.step === "select_vehicle") {
    await supabase
      .from("kakao_vehicle_sessions")
      .delete()
      .eq("id", vehicleSession.id);
    vehicleSession = null;
  }

  return kakaoResponse(
    `🅿️ 주차완료 처리되었습니다.\n\n차량: ${myUsage.vehicle_number}\n운전자: ${employee.name}\n주차위치: ${finalParkingLocation}`
  );
}

// 차량 현황 자연어 조회
const normalizedVehicleQuery = utterance.replace(/\s/g, "");

const isVehicleStatusQuery =
  normalizedVehicleQuery.includes("차량현황") ||
  normalizedVehicleQuery.includes("사용가능한차량") ||
  normalizedVehicleQuery.includes("사용가능한차") ||
  normalizedVehicleQuery.includes("운행중인차량") ||
  normalizedVehicleQuery.includes("운행중인차") ||
  normalizedVehicleQuery.includes("운행중인차량");

if (isVehicleStatusQuery) {
  const { data: vehicles, error: vehicleError } = await supabase
    .from("work_vehicles")
    .select("id, vehicle_number")
    .order("vehicle_number", { ascending: true });

  if (vehicleError) {
    console.error("[Kakao 차량 현황 조회 오류]", vehicleError);
    return kakaoResponse("차량 현황을 조회하지 못했습니다.");
  }

  if (!vehicles || vehicles.length === 0) {
    return kakaoResponse("등록된 차량이 없습니다.", []);
  }

  const { data: activeUsages, error: usageError } = await supabase
    .from("work_vehicle_usage")
    .select("vehicle_id, user_name, destination, used_at")
    .eq("is_parked", false)
    .order("used_at", { ascending: false });

  if (usageError) {
    console.error("[Kakao 운행 차량 조회 오류]", usageError);
    return kakaoResponse("차량 운행 상태를 확인하지 못했습니다.");
  }

  const activeMap = new Map<string, any>();

  (activeUsages || []).forEach((usage) => {
    if (!activeMap.has(String(usage.vehicle_id))) {
      activeMap.set(String(usage.vehicle_id), usage);
    }
  });

  const availableOnly =
    normalizedVehicleQuery.includes("사용가능한");

  const runningOnly =
    normalizedVehicleQuery.includes("운행중인");

  const filteredVehicles = vehicles.filter((vehicle) => {
    const isRunning = activeMap.has(String(vehicle.id));

    if (availableOnly) return !isRunning;
    if (runningOnly) return isRunning;

    return true;
  });

  const heading = availableOnly
    ? "🚗 사용 가능한 차량"
    : runningOnly
    ? "🚙 현재 운행 중인 차량"
    : "🚗 전체 차량 현황";

  if (filteredVehicles.length === 0) {
    return kakaoResponse(
      availableOnly
        ? "현재 사용 가능한 차량이 없습니다."
        : "현재 운행 중인 차량이 없습니다.",
      []
    );
  }

  const result = filteredVehicles.map((vehicle) => {
    const usage = activeMap.get(String(vehicle.id));

    if (usage) {
      return `🔴 ${vehicle.vehicle_number} — 운행 중\n   운전자: ${usage.user_name}\n   목적지: ${usage.destination || "미입력"}`;
    }

    return `🟢 ${vehicle.vehicle_number} — 사용 가능`;
  });

  return kakaoResponse(
    `${heading}\n\n${result.join("\n\n")}`,
    []
  );
}



    // 차량 선택 대기 중 새 차량 등록 문장이 들어오면 이전 선택 세션만 정리하고 새 입력 처리
    if (
      vehicleSession?.step === "select_vehicle" &&
      !utterance.startsWith("차량선택 ") &&
      (isVehicleRegistrationIntent(utterance) || isMaterialIntent(utterance))
    ) {
      const { error: staleSessionDeleteError } = await supabase
        .from("kakao_vehicle_sessions")
        .delete()
        .eq("id", vehicleSession.id);

      if (staleSessionDeleteError) {
        console.error("[Kakao 이전 차량 선택 세션 정리 오류]", staleSessionDeleteError);
        return kakaoResponse("이전 차량 선택 정보를 정리하지 못했습니다. 잠시 후 다시 시도해주세요.");
      }

      vehicleSession = null;
    }

    // 차량 사용 등록 시작 - 운전자 전용
    if (
  !vehicleSession &&
  (
    utterance === "차량 사용 등록" ||
    isVehicleRegistrationIntent(utterance)
  )
) {
      const canDrive = Array.isArray(employee.yard_cert_details) &&
        employee.yard_cert_details.some((cert: any) =>
          String(cert?.name || "").replace(/\s/g, "").includes("작업용차량운전자교육")
        );

      if (!canDrive) {
        return kakaoResponse(
          "차량 운전 등록 권한이 없습니다.\n작업용차량운전자교육 이수자만 운전자로 등록할 수 있습니다."
        );
      }

      const { data: vehicles, error: vehicleError } = await supabase
        .from("work_vehicles")
        .select("id, vehicle_number")
        .order("vehicle_number", { ascending: true });

      if (vehicleError) {
        console.error("[Kakao 차량 목록 오류]", vehicleError);
        return kakaoResponse("차량 목록을 조회하지 못했습니다.");
      }

      if (!vehicles || vehicles.length === 0) {
        return kakaoResponse("등록된 차량이 없습니다.");
      }

      // 입력 문장에 포함된 직원 이름을 app_users에서 확인해 동승자로 판별
const inputNameCandidates = [...new Set(
  utterance
    .split(/[\s,，、]+/)
    .map((value) => value.trim())
    .filter((value) => /^[가-힣A-Za-z0-9]{2,10}$/.test(value))
)];

let appUserNames: string[] = [];
if (inputNameCandidates.length > 0) {
  const { data: candidateEmployees, error: candidateEmployeeError } = await supabase
    .from("app_users")
    .select("name, department")
    .in("name", inputNameCandidates);

  if (candidateEmployeeError) {
    console.error("[Kakao 동승자 이름 확인 오류]", candidateEmployeeError);
    return kakaoResponse("동승자 정보를 확인하지 못했습니다.");
  }

  appUserNames = (candidateEmployees || [])
    .filter((person) => person.department !== "퇴사자")
    .map((person) => person.name);
}

// 자연어 입력 내용 추출
const parsed = parseVehicleNaturalLanguage(utterance, vehicles, appUserNames);

// 차량 목록 저장
const vehicleList = vehicles.slice(0, 10).map((v, i) => ({
  index: i + 1,
  id: v.id,
  vehicle_number: v.vehicle_number
}));

// 자연어로 차량을 지정하지 않은 경우
if (!parsed.vehicle) {
  const { error: saveError } = await supabase
    .from("kakao_vehicle_sessions")
    .upsert({
      bot_id: String(botId),
      kakao_user_id: String(kakaoUserId),
      employee_id: String(employee.id),
      step: "select_vehicle",
      session_data: {
        flow: "driver",
        vehicle_list: vehicleList,
        pending_destination: parsed.destination,
        pending_purpose: parsed.purpose,
        pending_companions: parsed.companions
      },
      expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      updated_at: new Date().toISOString()
    }, {
      onConflict: "bot_id,kakao_user_id"
    });

  if (saveError) {
    console.error("[Kakao 차량 세션 저장 오류]", saveError);
    return kakaoResponse("차량 등록을 시작하지 못했습니다.");
  }

  return kakaoResponse(
    `🚗 등록할 차량을 알려주세요.\n\n사용 가능한 차량:\n${vehicles
      .map((v) => `• ${v.vehicle_number}`)
      .join("\n")}\n\n차량 이름을 메시지로 입력해주세요.`
  );
}

// 자연어로 차량을 지정한 경우 기존 운행 중 확인 절차 진행
const selectedVehicle = parsed.vehicle;

const { data: activeVehicleUsage, error: activeVehicleError } = await supabase
  .from("work_vehicle_usage")
  .select("id, user_name, destination, used_at")
  .eq("vehicle_id", selectedVehicle.id)
  .eq("is_parked", false)
  .limit(1);

if (activeVehicleError) {
  console.error("[Kakao 운행 중 차량 확인 오류]", activeVehicleError);
  return kakaoResponse("차량 운행 상태를 확인하지 못했습니다. 잠시 후 다시 시도해주세요.");
}

if (activeVehicleUsage && activeVehicleUsage.length > 0) {
  const usage = activeVehicleUsage[0];
  return kakaoResponse(
    `🚨 ${selectedVehicle.vehicle_number} 차량은 현재 운행 중입니다.\n\n운전자: ${usage.user_name}\n목적지: ${usage.destination || "미입력"}\n\n다른 차량을 알려주세요.`
  );
}

// 자연어로 입력한 동승자도 기존 직원 정보로 검증
const companionNames = parsed.companions ?? [];

if (companionNames.length > 5) {
  return kakaoResponse("동승자는 최대 5명까지 입력할 수 있습니다.");
}

if (new Set(companionNames).size !== companionNames.length) {
  return kakaoResponse("동승자 이름이 중복되었습니다. 이름을 확인해주세요.");
}

if (companionNames.some((name) => name === employee.name)) {
  return kakaoResponse("운전자 본인은 동승자로 등록할 수 없습니다.");
}



// 입력되지 않은 필수 항목부터 질문
const requiredDestinationPurposes = ["출장", "자재이동", "공구운반"];

const needsDestination = requiredDestinationPurposes.includes(
  parsed.purpose || ""
);

const nextStep = !parsed.purpose
  ? "enter_purpose"
  : needsDestination && !parsed.destination
  ? "enter_destination"
  : parsed.companions === null
  ? "enter_companions"
  : "confirm_vehicle_usage";

  // 차량 등록 다음 단계 세션 저장
const { error: sessionSaveError } = await supabase
  .from("kakao_vehicle_sessions")
  .upsert({
    bot_id: String(botId),
    kakao_user_id: String(kakaoUserId),
    employee_id: String(employee.id),
    step: nextStep,
    session_data: {
      flow: "driver",
      vehicle_id: selectedVehicle.id,
      vehicle_number: selectedVehicle.vehicle_number,
      destination: parsed.destination,
      purpose: parsed.purpose,
      companions: parsed.companions ?? []
    },
    expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    updated_at: new Date().toISOString()
  }, {
    onConflict: "bot_id,kakao_user_id"
  });

if (sessionSaveError) {
  console.error("[Kakao 차량 등록 세션 저장 오류]", sessionSaveError);
  return kakaoResponse("차량 등록 정보를 저장하지 못했습니다. 다시 시도해주세요.");
}

if (nextStep === "enter_purpose") {
  return kakaoResponse(
    `🚗 차량: ${selectedVehicle.vehicle_number}\n\n차량 사용 목적을 알려주세요.`
  );
}

if (nextStep === "enter_destination") {
  return kakaoResponse(
    `🚗 차량: ${selectedVehicle.vehicle_number}\n사용 목적: ${parsed.purpose}\n\n이동할 목적지를 알려주세요.`
  );
}

if (nextStep === "enter_companions") {
  return kakaoResponse(
    `🚗 차량: ${selectedVehicle.vehicle_number}\n📍 목적지: ${parsed.destination || "미입력"}\n사용 목적: ${parsed.purpose}\n\n동승자 이름을 알려주세요. 없으면 '없음'이라고 입력해주세요.`
  );
}
return kakaoResponse(
  `🚗 차량 사용 등록 내용 확인\n\n차량: ${selectedVehicle.vehicle_number}\n운전자: ${employee.name}\n목적지: ${parsed.destination || "미작성"}\n사용 목적: ${parsed.purpose}\n동승자: ${companionNames.length > 0 ? companionNames.join(", ") : "없음"}\n\n위 내용으로 등록하시겠습니까?`,
  [
    { label: "등록하기", action: "message", messageText: "차량 사용 등록 확정" },
    { label: "취소", action: "message", messageText: "차량 등록 취소" }
  ]
);
    }

    // 동승자 본인 등록 시작
    if (utterance === "동승자 등록") {
      const now = new Date();

      // 현재 운행 중이며 주차 완료되지 않은 차량 조회
      const { data: activeUsages, error: activeUsageError } = await supabase
        .from("work_vehicle_usage")
        .select("id, vehicle_id, vehicle_number, user_id, user_name, used_at, companions, destination")
        .eq("is_parked", false)
        .lte("used_at", now.toISOString())
        .order("used_at", { ascending: false });

      if (activeUsageError) {
        console.error("[Kakao 동승자 차량 조회 오류]", activeUsageError);
        return kakaoResponse("현재 운행 중인 차량을 조회하지 못했습니다.");
      }

      if (!activeUsages || activeUsages.length === 0) {
        return kakaoResponse("현재 동승자로 등록할 수 있는 차량이 없습니다.");
      }

      const { error: saveError } = await supabase
        .from("kakao_vehicle_sessions")
        .upsert({
          bot_id: String(botId),
          kakao_user_id: String(kakaoUserId),
          employee_id: String(employee.id),
          step: "select_companion_vehicle",
          session_data: {
            flow: "companion"
          },
          expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
          updated_at: now.toISOString()
        }, {
          onConflict: "bot_id,kakao_user_id"
        });

      if (saveError) {
        console.error("[Kakao 동승자 세션 저장 오류]", saveError);
        return kakaoResponse("동승자 등록을 시작하지 못했습니다.");
      }

      const replies = activeUsages.slice(0, 10).map((usage) => ({
        label: usage.vehicle_number,
        action: "message" as const,
        messageText: `동승차량선택:${usage.id}`
      }));

      replies.push({
        label: "취소",
        action: "message" as const,
        messageText: "차량 등록 취소"
      });

      return kakaoResponse(
        "👥 동승자로 탑승한 차량을 선택해주세요.",
        replies
      );
    }


    // 동승자 본인 등록 - 차량 선택 및 본인 추가
    if (
      vehicleSession?.step === "select_companion_vehicle" &&
      utterance.startsWith("동승차량선택:")
    ) {
      const usageId = utterance.replace("동승차량선택:", "").trim();


     
// 선택한 차량의 현재 운행 기록 확인
      const { data: usage, error: usageError } = await supabase
        .from("work_vehicle_usage")
        .select("id, vehicle_number, user_id, user_name, companions, destination, is_parked, used_at")
        .eq("id", usageId)
        .eq("is_parked", false)
        .lte("used_at", new Date().toISOString())
        .maybeSingle();

      if (usageError) {
        console.error("[Kakao 동승자 운행기록 확인 오류]", usageError);
        return kakaoResponse("차량 사용 정보를 확인하지 못했습니다.");
      }

      if (!usage) {
        return kakaoResponse("해당 차량은 더 이상 동승 등록할 수 없습니다. 다시 시작해주세요.");
      }

      // 운전자 본인은 동승자로 추가할 수 없음
      if (String(usage.user_id) === String(employee.id)) {
        return kakaoResponse("본인이 운전자인 차량에는 동승자로 등록할 수 없습니다.");
      }

      const companions = Array.isArray(usage.companions)
        ? usage.companions
        : [];

      // 이미 등록된 동승자인지 확인
      const alreadyRegistered = companions.some(
        (name: string) =>
          String(name).replace(/\s/g, "") ===
          String(employee.name).replace(/\s/g, "")
      );

      if (alreadyRegistered) {
        return kakaoResponse("이미 해당 차량의 동승자로 등록되어 있습니다.");
      }

      // 본인 이름 추가
      const updatedCompanions = [...companions, employee.name];

      const { error: updateError } = await supabase
        .from("work_vehicle_usage")
        .update({
          companions: updatedCompanions,
          updated_at: new Date().toISOString()
        })
        .eq("id", usage.id)
        .eq("is_parked", false);

      if (updateError) {
        console.error("[Kakao 동승자 등록 오류]", updateError);
        return kakaoResponse("동승자 등록에 실패했습니다.");
      }

      await supabase
        .from("kakao_vehicle_sessions")
        .delete()
        .eq("id", vehicleSession.id);

      return kakaoResponse(
        `✅ 동승자 등록이 완료되었습니다.\n\n차량: ${usage.vehicle_number}\n운전자: ${usage.user_name}\n목적지: ${usage.destination || "정보 없음"}\n동승자: ${updatedCompanions.join(", ")}`
      );
    }



    // 선택한 차량 확인
   if (
  vehicleSession?.step === "select_vehicle" &&
  utterance.startsWith("차량선택 ")
) {
      const selectedIndex = Number(
  utterance.replace("차량선택 ", "").trim()
);

const vehicleList = vehicleSession.session_data?.vehicle_list;

const selectedItem = Array.isArray(vehicleList)
  ? vehicleList.find((v: any) => v.index === selectedIndex)
  : null;

if (!selectedItem) {
  return kakaoResponse("선택한 차량을 확인하지 못했습니다. 다시 차량을 선택해주세요.");
}

const vehicleId = selectedItem.id;

      const { data: selectedVehicle, error: selectedVehicleError } = await supabase
        .from("work_vehicles")
        .select("id, vehicle_number")
        .eq("id", vehicleId)
        .maybeSingle();

      if (selectedVehicleError || !selectedVehicle) {
        return kakaoResponse("선택한 차량을 확인하지 못했습니다. 다시 차량을 선택해주세요.");
      }
// 선택한 차량이 현재 운행 중인지 확인
const { data: activeVehicleUsage, error: activeVehicleError } = await supabase
  .from("work_vehicle_usage")
  .select("id, user_name, destination, used_at")
  .eq("vehicle_id", selectedVehicle.id)
  .eq("is_parked", false)
  .limit(1);

if (activeVehicleError) {
  console.error("[Kakao 운행 중 차량 확인 오류]", activeVehicleError);
  return kakaoResponse("차량 운행 상태를 확인하지 못했습니다. 잠시 후 다시 시도해주세요.");
}

if (activeVehicleUsage && activeVehicleUsage.length > 0) {
  const usage = activeVehicleUsage[0];

  return kakaoResponse(
    `🚨 ${selectedVehicle.vehicle_number} 차량은 현재 운행 중입니다.\n\n` +
    `운전자: ${usage.user_name}\n` +
    `목적지: ${usage.destination || "미입력"}\n\n` +
    "다른 차량을 선택해주세요."
  );
}
      const { error: updateError } = await supabase
        .from("kakao_vehicle_sessions")
        .update({
          step: "enter_destination",
          session_data: {
            flow: "driver",
            vehicle_id: selectedVehicle.id,
            vehicle_number: selectedVehicle.vehicle_number
          },
          expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
          updated_at: new Date().toISOString()
        })
        .eq("id", vehicleSession.id);

      if (updateError) {
        console.error("[Kakao 차량 선택 저장 오류]", updateError);
        return kakaoResponse("차량 선택 정보를 저장하지 못했습니다.");
      }

      return kakaoResponse(
        `🚗 차량: ${selectedVehicle.vehicle_number}\n\n이동할 목적지를 입력해주세요.`
      );
    }


    // 차량 사용 등록 - 목적지 입력
    if (vehicleSession?.step === "enter_destination") {
      const destination = utterance.trim();

      if (!destination || destination.length > 100) {
        return kakaoResponse("목적지를 입력해주세요. (최대 100자)");
      }

      const sessionData = vehicleSession.session_data || {};

      const { error: updateError } = await supabase
        .from("kakao_vehicle_sessions")
        .update({
          step: "enter_purpose",
          session_data: {
            ...sessionData,
            destination
          },
          expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
          updated_at: new Date().toISOString()
        })
        .eq("id", vehicleSession.id);

      if (updateError) {
        console.error("[Kakao 목적지 저장 오류]", updateError);
        return kakaoResponse("목적지를 저장하지 못했습니다.");
      }

      return kakaoResponse(
        `🚗 차량: ${sessionData.vehicle_number}\n📍 목적지: ${destination}\n\n차량 사용 목적을 입력해주세요.`
      );
    }


    // 차량 사용 등록 - 사용 목적 입력
    if (vehicleSession?.step === "enter_purpose") {
      if (!utterance || utterance.length > 200) {
        return kakaoResponse("차량 사용 목적을 입력해주세요. (최대 200자)");
      }

      const sessionData = vehicleSession.session_data || {};

      // 목적 입력 문장에 app_users 직원 이름이 있으면 동승자로 인식
      const purposeNameCandidates = [...new Set(
        utterance
          .split(/[\s,，、]+/)
          .map((value) => value.trim())
          .filter((value) => /^[가-힣A-Za-z0-9]{2,10}$/.test(value))
      )];

      let purposeAppUserNames: string[] = [];
      if (purposeNameCandidates.length > 0) {
        const { data: purposeEmployees, error: purposeEmployeeError } = await supabase
          .from("app_users")
          .select("name, department")
          .in("name", purposeNameCandidates);

        if (purposeEmployeeError) {
          console.error("[Kakao 목적 입력 동승자 확인 오류]", purposeEmployeeError);
          return kakaoResponse("동승자 정보를 확인하지 못했습니다.");
        }

        purposeAppUserNames = (purposeEmployees || [])
          .filter((person) => person.department !== "퇴사자")
          .map((person) => person.name);
      }

      const parsedPurposeInput = parseVehicleNaturalLanguage(
        utterance,
        [],
        purposeAppUserNames
      );
      const purpose = parsedPurposeInput.purpose || utterance.trim();
      const companionNames = parsedPurposeInput.companions || [];

      if (companionNames.length > 5) {
        return kakaoResponse("동승자는 최대 5명까지 입력할 수 있습니다.");
      }

      if (companionNames.includes(employee.name)) {
        return kakaoResponse("운전자 본인은 동승자로 등록할 수 없습니다.");
      }

      const { error: updateError } = await supabase
        .from("kakao_vehicle_sessions")
        .update({
          step: "confirm_vehicle_usage",
          session_data: {
            ...sessionData,
            purpose,
            companions: companionNames
          },
          expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
          updated_at: new Date().toISOString()
        })
        .eq("id", vehicleSession.id);

      if (updateError) {
        console.error("[Kakao 사용 목적 저장 오류]", updateError);
        return kakaoResponse("차량 사용 목적을 저장하지 못했습니다.");
      }

      return kakaoResponse(
        `🚗 차량 사용 등록 내용 확인\n\n차량: ${sessionData.vehicle_number}\n운전자: ${employee.name}\n목적지: ${sessionData.destination || "미작성"}\n사용 목적: ${purpose}\n동승자: ${companionNames.length > 0 ? companionNames.join(", ") : "없음"}\n\n위 내용으로 등록하시겠습니까?`,
        [
          { label: "등록하기", action: "message", messageText: "차량 사용 등록 확정" },
          { label: "취소", action: "message", messageText: "차량 등록 취소" }
        ]
      );
    }


    // 차량 사용 등록 - 동승자 입력
    if (vehicleSession?.step === "enter_companions") {
      const sessionData = vehicleSession.session_data || {};

      let companionNames: string[] = [];

      if (utterance !== "없음") {
        companionNames = utterance
          .split(",")
          .map((name) => name.trim())
          .filter(Boolean);

        if (companionNames.length > 5) {
          return kakaoResponse("동승자는 최대 5명까지 입력할 수 있습니다.");
        }

        if (new Set(companionNames).size !== companionNames.length) {
          return kakaoResponse("동승자 이름이 중복되었습니다. 중복을 확인하고 다시 입력해주세요.");
        }

        if (companionNames.some((name) => name === employee.name)) {
          return kakaoResponse("운전자 본인은 동승자로 등록할 수 없습니다.");
        }

        const { data: employees, error: companionError } = await supabase
          .from("app_users")
          .select("id, name, department")
          .in("name", companionNames);

        if (companionError) {
          console.error("[Kakao 동승자 확인 오류]", companionError);
          return kakaoResponse("동승자 정보를 확인하지 못했습니다.");
        }

        const activeEmployees = (employees || []).filter(
          (person) => person.department !== "퇴사자"
        );

        const foundNames = new Set(
          activeEmployees.map((person) => person.name)
        );

        const missingNames = companionNames.filter(
          (name) => !foundNames.has(name)
        );

        if (missingNames.length > 0) {
          return kakaoResponse(
            `다음 직원 이름을 확인할 수 없습니다.\n${missingNames.join(", ")}\n\n직원 이름을 정확히 입력해주세요.`
          );
        }
      }

      const { error: updateError } = await supabase
        .from("kakao_vehicle_sessions")
        .update({
          step: "confirm_vehicle_usage",
          session_data: {
            ...sessionData,
            companions: companionNames
          },
          expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
          updated_at: new Date().toISOString()
        })
        .eq("id", vehicleSession.id);

      if (updateError) {
        console.error("[Kakao 동승자 저장 오류]", updateError);
        return kakaoResponse("동승자 정보를 저장하지 못했습니다.");
      }

      return kakaoResponse(
        `🚗 차량 사용 등록 내용 확인\n\n차량: ${sessionData.vehicle_number}\n운전자: ${employee.name}\n목적지: ${sessionData.destination || "미작성"}\n사용 목적: ${sessionData.purpose}\n동승자: ${companionNames.length > 0 ? companionNames.join(", ") : "없음"}\n\n위 내용으로 등록하시겠습니까?`,
        [
          { label: "등록하기", action: "message", messageText: "차량 사용 등록 확정" },
          { label: "취소", action: "message", messageText: "차량 등록 취소" }
        ]
      );
    }

    
    // 차량 사용 등록 - 안전운전 확인서 표시
    if (
      vehicleSession?.step === "confirm_vehicle_usage" &&
      utterance === "차량 사용 등록 확정"
    ) {
      const { error: updateError } = await supabase
        .from("kakao_vehicle_sessions")
        .update({
          step: "confirm_speed_rule",
          expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
          updated_at: new Date().toISOString()
        })
        .eq("id", vehicleSession.id);

      if (updateError) {
        console.error("[Kakao 안전운전 확인 단계 오류]", updateError);
        return kakaoResponse("안전운전 확인서를 불러오지 못했습니다.");
      }

      return kakaoResponse(
        "🚗 사내 차량 안전운전 확인서\n\n아래 사진의 구역별·차종별 제한속도를 반드시 확인해주세요.\n\n확인서 내용을 숙지하고 안전운전 수칙을 준수하는 데 동의하십니까?",
        [
          {
            label: "확인 및 동의",
            action: "message",
            messageText: "안전운전 확인 동의"
          },
          {
            label: "동의하지 않음",
            action: "message",
            messageText: "안전운전 확인 거부"
          }
        ],
        "https://lou-dealt-entries-warranty.trycloudflare.com/yard_road.png"
      );
    }


    // 안전운전 확인 동의 및 차량 사용 최종 저장
    if (
      vehicleSession?.step === "confirm_speed_rule" &&
      utterance === "안전운전 확인 동의"
    ) {
      const sessionData = vehicleSession.session_data || {};

     const requiredDestinationPurposes = ["출장", "자재이동", "공구운반"];

if (
  sessionData.flow !== "driver" ||
  !sessionData.vehicle_id ||
  !sessionData.purpose ||
  (requiredDestinationPurposes.includes(sessionData.purpose) &&
    !sessionData.destination)
) {
        return kakaoResponse("차량 등록 정보가 올바르지 않습니다. 처음부터 다시 진행해주세요.");
      }

      // 차량이 이미 사용 중인지 확인
      const now = new Date();

      const { data: activeUsage, error: activeUsageError } = await supabase
        .from("work_vehicle_usage")
        .select("id, user_name")
        .eq("vehicle_id", sessionData.vehicle_id)
        .eq("is_parked", false)
        .lte("used_at", now.toISOString())
        .order("used_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (activeUsageError) {
        console.error("[Kakao 차량 사용 확인 오류]", activeUsageError);
        return kakaoResponse("차량 사용 상태를 확인하지 못했습니다.");
      }

      if (activeUsage) {
        return kakaoResponse(
          `이미 사용 중인 차량입니다.\n현재 운전자: ${activeUsage.user_name}\n\n차량 등록을 취소하고 다시 시작해주세요.`,
          [
            { label: "등록 취소", action: "message", messageText: "차량 등록 취소" }
          ]
        );
      }

      // 동의한 시각 기록
      const confirmedAt = now.toISOString();


      const { error: insertError } = await supabase
        .from("work_vehicle_usage")
               .insert({
          vehicle_id: sessionData.vehicle_id,
          vehicle_number: sessionData.vehicle_number,
          user_id: employee.id,
          user_name: employee.name,
          used_at: confirmedAt,
          mileage: null,
          destination: sessionData.destination || "미작성",
          purpose: sessionData.purpose,
          companions: sessionData.companions || [],
          is_business_trip: false,
          maintenance_start_date: null,
          maintenance_end_date: null,
          is_parked: false,
          parking_remarks: null,
          speed_rule_confirmed_at: confirmedAt
        });

      if (insertError) {
        console.error("[Kakao 차량 사용 등록 오류]", insertError);
        return kakaoResponse("차량 사용 등록에 실패했습니다. 다시 시도해주세요.");
      }

      await supabase
        .from("kakao_vehicle_sessions")
        .delete()
        .eq("id", vehicleSession.id);

      return kakaoResponse(
        `✅ 차량 사용 등록이 완료되었습니다.\n\n🚗 차량: ${sessionData.vehicle_number}\n운전자: ${employee.name}\n목적지: ${sessionData.destination || "미작성"}\n사용 목적: ${sessionData.purpose}\n동승자: ${(sessionData.companions || []).join(", ") || "없음"}\n안전운전 확인: 동의 완료\n확인 시각: ${now.toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })}`
      );
    }

    // 안전운전 확인 거부
    if (
      vehicleSession?.step === "confirm_speed_rule" &&
      utterance === "안전운전 확인 거부"
    ) {
      await supabase
        .from("kakao_vehicle_sessions")
        .delete()
        .eq("id", vehicleSession.id);

      return kakaoResponse(
        "안전운전 확인에 동의하지 않아 차량 사용 등록이 취소되었습니다.\n차량을 이용하려면 확인서를 숙지하고 동의해야 합니다."
      );
    }


    // 오늘 전체 업무 조회: 개인 업무 조회와 별도 명령으로 분리
    const isTodayAllWorkQuery = ["오늘전체업무", "오늘전체업무확인", "전체오늘업무", "오늘업무전체"].includes(normalizedInput);
    if (isTodayAllWorkQuery) {
      const today = getKoreaDate();
      const { data: allTodayTasks, error: allTasksError } = await supabase.from("tasks")
        .select("*")
        .eq("task_type", "DAILY")
        .eq("start_date", today)
        .order("created_at", { ascending: true });
      if (allTasksError) {
        console.error("[Kakao 오늘 전체 업무 조회 오류]", allTasksError);
        return kakaoResponse("오늘 전체 업무를 조회하지 못했습니다.");
      }
      if (!allTodayTasks?.length) return kakaoResponse("오늘 등록된 전체 일일업무가 없습니다.");
      const statusLabel: Record<string, string> = { PENDING: "대기", IN_PROGRESS: "진행중", COMPLETED: "완료" };
      const results = allTodayTasks.map((task: any, i: number) => {
        const names = [...new Set([
          ...nameList(task.assigned_names), ...nameList(task.day_workers),
          ...nameList(task.evening_workers), ...nameList(task.night_workers),
          cleanText(task.assigned_name)
        ].filter(Boolean))];
        const nameLines: string[] = [];
        for (let n = 0; n < names.length; n += 5) nameLines.push(names.slice(n, n + 5).join(", "));
        const status = `${statusLabel[task.status] || task.status || "미지정"}${task.status === "COMPLETED" && task.completion_pending_review ? " (관리자 최종확인 대기)" : ""}`;
        const descriptionLines = task.description?.trim()
          ? task.description.trim().split(/\r?\n/).map((line: string) => `  • ${line}`).join("\n")
          : "";
        return `━━━━━━━━━━\n${i + 1}. ${task.title || "제목 없음"}\n⏰ ${task.time_slot || "시간 미지정"}\n👥 담당 (${names.length}명)\n${nameLines.length ? nameLines.join("\n") : "담당자 미지정"}\n📌 상태: ${status}${descriptionLines ? `\n📝 내용/위치\n${descriptionLines}` : ""}`;
      });
      return kakaoResponse(`📋 오늘 전체 업무 (${allTodayTasks.length}건)\n${results.join("\n\n")}`);
    }

    // 업무현황 자연어 조회 및 상태변경 시작
    const isOwnTodayWork = ["오늘업무", "오늘일", "오늘내업무", "오늘업무확인", "내업무", "내업무확인"].includes(normalizedInput)
      || (normalizedInput.includes("오늘") && (normalizedInput.includes("업무") || normalizedInput.endsWith("일")) && !normalizedInput.includes("시작") && !normalizedInput.includes("종료"));
    const isCompletedWorkQuery = ["오늘완료업무", "완료업무", "금일완료업무"].includes(normalizedInput);
    const timeSlot = normalizedInput.includes("오전") ? "오전" : normalizedInput.includes("오후") ? "오후" : normalizedInput.includes("종일") ? "종일" : null;
    const isWorkStartCommand = normalizedInput.includes("업무시작") || normalizedInput.endsWith("시작");
    const isWorkEndCommand = normalizedInput.includes("업무종료") || normalizedInput.endsWith("종료");

    if ((isWorkStartCommand || isWorkEndCommand) && !timeSlot) {
      return kakaoResponse("업무 상태를 변경하려면 시간대를 꼭 입력해주세요.\n예: 오전 업무 시작 / 오후 업무 시작 / 종일 업무 종료");
    }

    if (isWorkStartCommand || isWorkEndCommand) {
      const today = getKoreaDate();
      const { data: allTodayTasks, error: taskError } = await supabase.from("tasks")
        .select("*")
        .eq("task_type", "DAILY")
        .eq("start_date", today)
        .order("created_at", { ascending: true });
      const tasks = (allTodayTasks || []).filter((task: any) => taskAssignedTo(task, employee.name));
      if (taskError) {
        console.error("[Kakao 상태변경 업무조회 오류]", taskError);
        return kakaoResponse("오늘 업무를 조회하지 못했습니다.");
      }
      const expectedStatus = isWorkStartCommand ? "PENDING" : "IN_PROGRESS";
      const selectedTasks = (tasks || []).filter((task: any) => normalized(task.time_slot || "").includes(normalized(timeSlot || "")) && task.status === expectedStatus);
      if (!selectedTasks.length) {
        return kakaoResponse(`${timeSlot} 시간대에 '${expectedStatus}' 상태인 업무가 없습니다.\n현재 업무 상태를 확인해주세요.`);
      }
      const action = isWorkStartCommand ? "start" : "complete";
      const sessionData = {
        action,
        time_slot: timeSlot,
        task_ids: selectedTasks.map((task) => task.id),
        task_titles: selectedTasks.map((task) => task.title),
      };
      // 기존 대화가 남아 있어도 현재 요청으로 교체합니다. onConflict 제약조건/스키마 캐시 차이로
      // upsert가 실패하는 환경을 피하기 위해 사용자별 기존 세션을 지운 뒤 새 세션을 저장합니다.
      const { error: clearSessionError } = await supabase.from("kakao_work_sessions")
        .delete().eq("bot_id", String(botId)).eq("kakao_user_id", String(kakaoUserId));
      if (clearSessionError) {
        console.error("[Kakao 업무 세션 초기화 오류]", clearSessionError);
        return kakaoResponse(`업무 상태변경 세션을 준비하지 못했습니다. (${clearSessionError.message})`);
      }
      const { error: saveError } = await supabase.from("kakao_work_sessions").insert({
        bot_id: String(botId), kakao_user_id: String(kakaoUserId), employee_id: String(employee.id),
        step: "safety_confirm", session_data: sessionData,
        expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(), updated_at: new Date().toISOString()
      });
      if (saveError) {
        console.error("[Kakao 업무 상태변경 세션 저장 오류]", saveError);
        return kakaoResponse(`업무 상태변경을 시작하지 못했습니다. (${saveError.message})`);
      }
      const verb = action === "start" ? "시작" : "종료";
      return kakaoResponse(
        `📋 ${timeSlot} 업무 ${verb} 전 안전확인\n\n${selectedTasks.map((task, i) => `${i + 1}. ${task.title}`).join("\n")}\n\n${(action === "start" ? START_SAFETY_ITEMS : FINISH_SAFETY_ITEMS).map((item, i) => `${i + 1}. ${item}`).join("\n")}\n\n위 항목을 모두 확인한 뒤 '안전확인 완료'를 눌러주세요.\n취소하려면 '취소'라고 입력해주세요.`,
        [{ label: "안전확인 완료", action: "message", messageText: "안전확인 완료" }, { label: "취소", action: "message", messageText: "취소" }]
      );
    }

    if (isOwnTodayWork || isCompletedWorkQuery) {
      const today = getKoreaDate();
      const { data: allTodayTasks, error: taskError } = await supabase.from("tasks")
        .select("*")
        .eq("task_type", "DAILY")
        .eq("start_date", today)
        .order("created_at", { ascending: true });
      const tasks = (allTodayTasks || []).filter((task: any) => taskAssignedTo(task, employee.name));
      if (taskError) {
        console.error("[Kakao 업무 조회 오류]", taskError);
        return kakaoResponse("오늘 업무 조회 중 오류가 발생했습니다.");
      }
      const filteredTasks = (tasks || []).filter((task) => !isCompletedWorkQuery || task.status === "COMPLETED");
      if (!filteredTasks.length) return kakaoResponse(isCompletedWorkQuery ? `${employee.name}님의 오늘 완료된 업무가 없습니다.` : `${employee.name}님의 오늘 등록된 업무가 없습니다.`);
      const result = filteredTasks.map((task, index) => `${index + 1}. ${task.title}\n시간: ${task.time_slot || "시간 미지정"}\n상태: ${({ PENDING: "대기", IN_PROGRESS: "진행중", COMPLETED: "완료" } as Record<string, string>)[task.status] || task.status || "미지정"}${task.status === "COMPLETED" && task.completion_pending_review ? " (관리자 최종확인 대기)" : ""}${task.description?.trim() ? `\n내용/위치: ${task.description.trim()}` : ""}`);
      return kakaoResponse(`📋 ${employee.name}님의 ${isCompletedWorkQuery ? "오늘 완료 업무" : "오늘 업무"}\n\n${result.join("\n\n")}`);
    }

    // 다른 직원 업무 조회: '홍길동 업무'
    if (normalizedInput.endsWith("업무") && !normalizedInput.startsWith("오늘") && !normalizedInput.startsWith("내")) {
      const requestedName = utterance.replace(/\s+/g, "").replace(/업무$/, "").replace(/의$/, "");
      if (requestedName && requestedName !== normalizeKakaoInput(employee.name)) {
        const { data: targetEmployee, error: targetError } = await supabase.from("app_users")
          .select("id, name, department").eq("name", requestedName).maybeSingle();
        if (targetError) {
          console.error("[Kakao 타 직원 조회 오류]", targetError);
          return kakaoResponse("직원 정보를 조회하지 못했습니다.");
        }
        if (!targetEmployee || targetEmployee.department === "퇴사자") return kakaoResponse(`'${requestedName}' 직원을 찾을 수 없습니다.`);
        const today = getKoreaDate();
        const { data: allTargetDayTasks, error: targetTaskError } = await supabase.from("tasks")
          .select("*")
          .eq("task_type", "DAILY").eq("start_date", today)
          .order("created_at", { ascending: true });
        const targetTasks = (allTargetDayTasks || []).filter((task: any) => taskAssignedTo(task, targetEmployee.name));
        if (targetTaskError) {
          console.error("[Kakao 타 직원 업무 조회 오류]", targetTaskError);
          return kakaoResponse("해당 직원의 업무를 조회하지 못했습니다.");
        }
        if (!targetTasks?.length) return kakaoResponse(`${targetEmployee.name}님의 오늘 등록된 업무가 없습니다.`);
        return kakaoResponse(`📋 ${targetEmployee.name}님의 오늘 업무\n\n${targetTasks.map((task, i) => `${i + 1}. ${task.title}\n시간: ${task.time_slot || "시간 미지정"}\n상태: ${({ PENDING: "대기", IN_PROGRESS: "진행중", COMPLETED: "완료" } as Record<string, string>)[task.status] || task.status || "미지정"}${task.description?.trim() ? `\n내용/위치: ${task.description.trim()}` : ""}`).join("\n\n")}`);
      }
    }

    // 자재 확인: 앱의 inventory / inventory_logs 테이블과 기존 재고 수량 구조 사용
    const isMaterialQuery = /(재고|남은수량|보유수량|수량|입고|반출|불출|교정|압력계|압력게이지|세척제|현상제|기자재|소모성|vbt)/i.test(normalizedInput);
    if (isMaterialQuery) {
      const { data: inventoryRows, error: inventoryError } = await supabase.from("inventory").select("*").limit(1000);
      if (inventoryError) return kakaoResponse("자재 정보를 조회하지 못했습니다.");
      const items: any[] = inventoryRows || [];
      const materialFields = (item: any) => ({
        name: normalized(item.name), item: normalized(item.item), category: normalized(item.category),
        vbt: normalized(item.vbt_type), sub: normalized(item.sub_equipment), model: normalized(item.maker_model),
        code: normalized(item.code || item.no), serial: normalized(item.serial_number)
      });
      const findMaterialItems = (rawQuery: string) => {
        const q = normalized(rawQuery).replace(/^(검색품목|품목)/, "");
        if (!q) return [];
        const aliases = q.includes("압력계") ? [q, "압력게이지"] : q.includes("압력게이지") ? [q, "압력계"] : [q];
        const isVbtSearch = q.includes("vbt");
        const vbtOnlyQuery = q === "vbt";
        const isVbtCodeQuery = /^vbt[-_]?[a-z0-9]+$/i.test(q) && !vbtOnlyQuery;
        const isManagementCode = /^(?:mat|eq|tool)[-_]?\d+$/i.test(q);
        const nonVbtPart = q.replace(/vbt(?:[-_][a-z0-9]+)?/gi, "");
        const nonVbtAliases = nonVbtPart.includes("압력계") ? [nonVbtPart, nonVbtPart.replace("압력계", "압력게이지")] : nonVbtPart.includes("압력게이지") ? [nonVbtPart, nonVbtPart.replace("압력게이지", "압력계")] : [nonVbtPart];
        return items.filter((item) => {
          const f = materialFields(item);
          const productFields = [f.name, f.item, f.category, f.vbt, f.sub, f.model];
          if (isVbtSearch) {
            // VBT 검색은 VBT 분류/품목 정보만 확인하고 MAT 관리번호·일련번호는 검색하지 않습니다.
            const vbtRelated = productFields.some((value) => value.includes("vbt")) || f.code.startsWith("vbt");
            if (!vbtRelated) return false;
            if (vbtOnlyQuery) return true;
            if (isVbtCodeQuery) return productFields.some((value) => value.includes(q)) || f.code === q;
            return nonVbtAliases.filter(Boolean).every((alias) => productFields.some((value) => value.includes(alias)));
          }
          if (isManagementCode) return f.code === q;
          return aliases.some((alias) => alias && productFields.some((value) => value.includes(alias)));
        });
      };
      const isInbound = normalizedInput.includes("입고");
      const isOutbound = /(반출|불출|사용)/.test(normalizedInput);
      const isCalibration = normalizedInput.includes("교정");
      const isAdmin = isAdminRole(employee.role);
      if (isCalibration && !isInbound && !isOutbound) {
        const calibrationItems = items.filter((item) => item.calibration_date || normalized(`${item.category || ""}${item.name || ""}${item.item || ""}${item.sub_equipment || ""}`).includes("교정"));
        if (!calibrationItems.length) return kakaoResponse("교정일자 또는 교정 대상 정보가 등록된 기자재가 없습니다.");
        return kakaoResponse(`🧰 기자재 교정일자\n\n${calibrationItems.slice(0, 40).map((item, i) => `${i + 1}. ${item.name || item.item || item.code || "품목"}\n관리번호: ${item.code || item.no || "미등록"}\n교정일: ${item.calibration_date || "미등록"}`).join("\n\n")}`);
      }
      if (isInbound && !isAdmin) return kakaoResponse("자재 입고 처리는 관리자만 할 수 있습니다. 관리자에게 요청해주세요.");
      const chunks = utterance.split(/[,，\n]+/).map((v) => v.trim()).filter(Boolean);
      const actionChunks = chunks.length ? chunks : [utterance];
      const parsed: { item: any; qty: number; memo: string }[] = [];
      for (const chunk of actionChunks) {
        const qtyMatch = chunk.match(/(\d+)\s*(?:개|EA|ea|캔|병|통|세트)?/i);
        const qty = Number(qtyMatch?.[1] || 0);
        const itemQuery = normalized(chunk)
          .replace(/\d+(?:개|ea|캔|병|통|세트)?/gi, "")
          .replace(/입고|반출|불출|사용|재고|남은수량|보유수량|수량|확인|기자재|소모성|품목/g, "");
        const candidates = findMaterialItems(itemQuery);
        const item = candidates.sort((a,b) => normalized(a.name || a.item).length - normalized(b.name || b.item).length)[0];
        if (item && qty > 0) parsed.push({ item, qty, memo: utterance.match(/[,，]\s*([^,，]+)$/)?.[1] || "카카오톡 자재 처리" });
      }
      if (isInbound || isOutbound) {
        if (!parsed.length) return kakaoResponse("품목과 수량을 함께 입력해주세요.\n예: 세척제 20캔 입고\n예: 세척제 10캔 반출, 8238 사용");
        const results: string[] = [];
        for (const entry of parsed) {
          const item = entry.item;
          const itemType = String(item.type || "");
          if (isInbound && !["고정", "소모성"].includes(itemType)) { results.push(`${item.name || item.item}: 입고 대상 유형이 아닙니다.`); continue; }
          const currentQty = Number(item.quantity || 0);
          const nextQty = isInbound ? currentQty + entry.qty : currentQty - entry.qty;
          if (nextQty < 0) { results.push(`${item.name || item.item}: 보유수량 부족 (현재 ${currentQty})`); continue; }
          const { data: updated, error: updateError } = await supabase.from("inventory").update({ quantity: nextQty, updated_at: new Date().toISOString() }).eq("id", item.id).eq("quantity", currentQty).select("id");
          if (updateError || !updated?.length) { results.push(`${item.name || item.item}: 재고 변경 실패 또는 수량이 변경되었습니다.`); continue; }
          const memo = isInbound ? (entry.memo || "카카오톡 입고") : (entry.memo || "카카오톡 사용");
          const operationAt = new Date().toISOString();
          const batchId = !isInbound && itemType === "소모성" ? (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `KAKAO-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`) : null;
          if (batchId) {
            const { error: batchError } = await supabase.from("inventory_batch_items").insert([{
              batch_id: batchId, inventory_id: item.id, inventory_type: "소모성", quantity: entry.qty,
              issued_by: employee.name, issued_at: operationAt, status: "USED", memo
            }]);
            if (batchError) {
              await supabase.from("inventory").update({ quantity: currentQty, updated_at: new Date().toISOString() }).eq("id", item.id).eq("quantity", nextQty);
              results.push(`${item.name || item.item}: 사용 이력 생성 실패로 재고를 원복했습니다.`);
              continue;
            }
          }
          const { error: logError } = await supabase.from("inventory_logs").insert([{
            inventory_id: item.id, item_code: item.code || null, item_name: item.name || item.item || null,
            type: isInbound ? "입고" : (itemType === "소모성" ? "소모성 사용" : "불출"), quantity: entry.qty,
            worker_name: employee.name, issued_by: employee.name, returned_by: null, memo, batch_id: batchId,
            is_new: true, created_at: operationAt
          }]);
          if (logError) {
            if (batchId) await supabase.from("inventory_batch_items").delete().eq("batch_id", batchId);
            await supabase.from("inventory").update({ quantity: currentQty, updated_at: new Date().toISOString() }).eq("id", item.id).eq("quantity", nextQty);
            results.push(`${item.name || item.item}: 이력 저장 실패로 재고를 원복했습니다.`);
          } else results.push(`${item.name || item.item}: ${entry.qty}${item.unit || "EA"} ${isInbound ? "입고" : "반출/사용"} 완료 (잔여 ${nextQty})`);
        }
        return kakaoResponse(`📦 자재 처리 결과\n\n${results.join("\n")}`);
      }
      const query = normalized(utterance)
        .replace(/남은수량|보유수량|재고|수량|확인|전체|기자재|소모성|소모품|자재|품목|남은/g, "");
      let found: any[];
      if (!query) {
        const asksEquipment = normalized(utterance).includes("기자재");
        const asksConsumable = normalized(utterance).includes("소모성") || normalized(utterance).includes("소모품");
        found = items.filter((item) => {
          const type = normalized(item.type || item.inventory_type || item.category || "");
          if (asksEquipment && !asksConsumable) return type.includes("고정") || type.includes("기자재") || type.includes("장비");
          if (asksConsumable && !asksEquipment) return type.includes("소모");
          return true;
        });
      } else found = findMaterialItems(query);
      if (!found.length) return kakaoResponse(`'${query || "자재"}' 품목을 찾지 못했습니다. 품목명 또는 VBT 분류를 확인해주세요.`);
      const totalQty = found.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
      const totalUnit = found.length && found.every((item) => item.unit === found[0].unit) ? (found[0].unit || "EA") : "개(단위 혼합)";
      return kakaoResponse(`📦 자재 보유수량\n검색 품목: ${query}\n일치 품목 ${found.length}건 / 전체 보유수량: ${totalQty} ${totalUnit}\n\n${found.slice(0, 40).map((item) => `• ${item.name || item.item || item.code}\n  관리번호: ${item.code || item.no || "미등록"}${item.serial_number ? `\n  S/N: ${item.serial_number}` : ""}${item.vbt_type ? `\n  VBT: ${item.vbt_type}` : ""}\n  보유: ${item.quantity ?? 0} ${item.unit || "EA"}`).join("\n\n")}`);
    }

    // 이벤트 + 교육일정 통합 조회: 두 테이블의 실제 레코드를 읽고 모든 텍스트 필드에서 검색합니다.
    const isScheduleQuery = /(이벤트|교육일정|교육|호선이동|dwt)/i.test(normalizedInput) && !isVehicleRegistrationIntent(utterance);
    if (isScheduleQuery) {
      const today = getKoreaDate();
      const isWeek = /(이번주|금주|주간)/.test(normalizedInput);
      const weekStartDate = (() => {
        const d = new Date(`${today}T12:00:00+09:00`);
        const day = d.getDay();
        d.setDate(d.getDate() - ((day + 6) % 7));
        return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
      })();
      const weekEndDate = shiftDate(weekStartDate, 6);
      const searchInput = normalizedInput.replace(/이번주|금주|주간|이벤트|교육일정|교육|확인|일정/g, "");
      const tokens = searchInput.match(/\d{3,5}|[a-z]+|[가-힣]+/g) || [];
      const educationOnly = /(교육일정|교육)/.test(normalizedInput) && !normalizedInput.includes("이벤트");
      const [eduResult, eventResult] = await Promise.all([
        supabase.from("educations").select("*").limit(1000),
        supabase.from("events").select("*").limit(1000),
      ]);
      if (eduResult.error && eventResult.error) {
        console.error("[Kakao 일정 조회 오류]", { education: eduResult.error, events: eventResult.error });
        return kakaoResponse(`이벤트 및 교육일정을 조회하지 못했습니다.\n교육: ${eduResult.error.message}\n이벤트: ${eventResult.error.message}`);
      }
      const rows = [
        ...(eduResult.data || []).map((row: any) => ({ ...row, scheduleType: "교육", date: row.edu_date || row.event_date || row.schedule_date || row.start_date || row.date || row.start_at || row.event_start_date || row.event_day || row.event_start_date || row.event_day })),
        ...(!educationOnly ? (eventResult.data || []).map((row: any) => ({ ...row, scheduleType: "이벤트", date: row.event_date || row.schedule_date || row.start_date || row.date || row.start_at || row.event_start_date || row.event_day })) : []),
      ];
      const filteredRows = rows.filter((row: any) => {
        const date = String(row.date || "").slice(0, 10);
        if (isWeek && date && (date < weekStartDate || date > weekEndDate)) return false;
        if (!isWeek && !tokens.length && date && date < today) return false;
        return true;
      });
      const strictMatches = tokens.length
        ? filteredRows.filter((row: any) => { const text = scheduleSearchText(row); return tokens.every((token) => text.includes(normalized(token))); })
        : filteredRows;
      // 호선번호와 선종(DWT)이 서로 다른 컬럼/표기로 저장된 경우를 위해 부분 일치도 허용합니다.
      const matches = strictMatches.length || !tokens.length
        ? strictMatches
        : filteredRows.filter((row: any) => { const text = scheduleSearchText(row); return tokens.some((token) => text.includes(normalized(token))); });
      matches.sort((a: any, b: any) => String(a.date || "9999-99-99").slice(0, 10).localeCompare(String(b.date || "9999-99-99").slice(0, 10)));
      if (!matches.length) return kakaoResponse(isWeek ? `이번 주(${weekStartDate}~${weekEndDate}) 이벤트 및 교육일정이 없습니다.` : "검색 조건에 해당하는 예정 이벤트·교육일정이 없습니다.");
      const sourceWarning = eduResult.error ? "\n(교육일정 테이블은 조회되지 않았습니다.)" : eventResult.error && !educationOnly ? "\n(일반 이벤트 테이블은 조회되지 않았습니다.)" : "";
      return kakaoResponse(`📅 ${isWeek ? "이번 주 이벤트 및 교육일정" : "이벤트·교육일정 검색 결과"}\n${matches.length}건${sourceWarning}\n\n${matches.slice(0, 50).map((row: any, i: number) => `${i + 1}. [${row.scheduleType}] ${row.title || row.event_name || row.name || row.subject || "제목 없음"}\n일자: ${row.date || "날짜 미정"}${row.time_slot ? ` (${row.time_slot})` : ""}${(row.location || row.place || row.venue) ? `\n장소: ${row.location || row.place || row.venue}` : ""}${(row.description || row.content || row.memo) ? `\n내용: ${row.description || row.content || row.memo}` : ""}${row.assigned_workers?.length ? `\n대상: ${nameList(row.assigned_workers).join(", ")}` : ""}`).join("\n\n")}`);
    }

    // 차량 현황 조회
    if (utterance === "차량 현황") {
      const { data: vehicles, error: vehicleError } = await supabase
        .from("work_vehicles")
        .select("id, vehicle_number")
        .order("vehicle_number", { ascending: true });

      const { data: usages, error: usageError } = await supabase
        .from("work_vehicle_usage")
        .select("id, vehicle_id, vehicle_number, user_name, used_at, destination, purpose, companions, is_parked, parking_remarks, maintenance_start_date, maintenance_end_date")
        .order("used_at", { ascending: false });

      if (vehicleError || usageError) {
        console.error("[Kakao 차량 조회 오류]", vehicleError || usageError);
        return kakaoResponse("차량 현황을 조회하지 못했습니다.");
      }

      const vehicleList = vehicles ?? [];

      if (vehicleList.length === 0) {
        return kakaoResponse("등록된 차량이 없습니다.");
      }

         const today = getKoreaDate();

      const result = vehicleList.map((vehicle) => {
        // 미래 예약은 현재 상태 판단에서 제외
        const records = (usages || [])
          .filter(
            (usage) =>
              usage.vehicle_id === vehicle.id &&
              new Date(usage.used_at).getTime() <= Date.now()
          )
          .sort(
            (a, b) =>
              new Date(b.used_at).getTime() -
              new Date(a.used_at).getTime()
          );

        const latest = records[0];

        // 오늘 정비 중인 차량 우선 확인
        const maintenance = (usages || []).find(
          (usage) =>
            usage.vehicle_id === vehicle.id &&
            usage.maintenance_start_date &&
            usage.maintenance_end_date &&
            usage.maintenance_start_date <= today &&
            usage.maintenance_end_date >= today
        );

        if (maintenance) {
          return `🚗 ${vehicle.vehicle_number}\n🔧 정비 중\n기간: ${maintenance.maintenance_start_date} ~ ${maintenance.maintenance_end_date}\n내용: ${maintenance.purpose || "정보 없음"}`;
        }

        if (!latest) {
          return `🚗 ${vehicle.vehicle_number}\n현재 사용 기록 없음`;
        }

        if (latest.is_parked) {
          return `🚗 ${vehicle.vehicle_number}\n🅿️ 주차 완료\n운전자: ${latest.user_name}\n주차정보: ${latest.parking_remarks || "정보 없음"}`;
        }

        return `🚗 ${vehicle.vehicle_number}\n⚠️ 주차 상태 미등록\n최근 사용자: ${latest.user_name}\n이동장소: ${latest.destination || "미입력"}\n목적: ${latest.purpose || "미입력"}\n최근 기록: ${new Date(latest.used_at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })}`;
      });

      return kakaoResponse(
        `🚘 전체 차량 현황\n\n${result.join("\n\n")}`
      );
    }
   return kakaoResponse(
  "안녕하세요! 통합현장관리 챗봇입니다.\n\n" +
  "업무현황, 자재확인, 이벤트확인, 차량사용을 도와드립니다.\n\n" +
  "하단의 '사용 예시' 버튼을 누르거나 '사용 예시'라고 입력하면 명령어 예시를 확인할 수 있습니다.\n\n" +
  "띄어쓰기는 무시하고 입력할 수 있습니다."
);
  } catch (error) {
    console.error("[Kakao API 오류]", error);
    return kakaoResponse("요청을 처리하지 못했습니다. 다시 시도해 주세요.");
  }
}
