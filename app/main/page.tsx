'use client';

import { calculateCareerDetails } from '@/lib/career';
import PushNotificationButton from '@/components/PushNotificationButton';
import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { 
  LogOut, 
  ShieldCheck,
  ChevronDown,
  UserRoundPen, 
  ListTodo, 
  Package, 
  GraduationCap,
  Users,
  Layers,
  Calendar,
  CalendarDays,
  Briefcase,
  Anchor,
  Bell,
  Home,
  Ship,
  CarFront,
  Menu,
  X,
  Sparkles
} from 'lucide-react';

import { supabase } from '@/lib/supabase';
import { callHrUsersApi } from '@/lib/hrUsersApi';
import { nextLogoutTime } from '@/lib/sessionTime';
import { callScheduleApi, clearMyScheduleCache, SCHEDULE_ENABLED, SCHEDULE_MENU_ENABLED, isOffCode, loadMyMonth, saveMyMonth, todayKey, todayStatusOf, type Leave, type MyMonth } from '@/lib/workSchedule';
import MySchedule from '@/components/schedule/MySchedule';
import { SHIP_MONITOR_ENABLED } from '@/lib/shipMonitor';
import {
  AppUser,
  InventoryItem,
  InventoryLog,
  Education,
  EducationRecord
} from '@/lib/types';

import WorkManagement, { AdminVehicleManagement } from '@/components/WorkManagement';
import WorkManagementEmployee from '@/components/WorkManagementEmployee';
import VehicleManagementEmployee from '@/components/VehicleManagementEmployee';
import MaterialManagement from '@/components/MaterialManagement';
import MaterialEmployee from '@/components/materialemployee';
import EducationManagement from '@/components/EducationManagement';
import HRManagement from '@/components/HRManagement';
import ScheduleManager from '@/components/schedule/ScheduleManager';
import ShipInfo from '@/components/ShipInfo';
import ShipLocationEmployee from '@/components/ShipLocationEmployee';
import NoticeBoard from '@/components/NoticeBoard';
import ProcedureAiModal from '@/components/ProcedureAiModal';
import { PROCEDURE_AI_ADMIN_ONLY } from '@/lib/procedureAccess';
import { DialogCard, TopNotice, TopLayer } from '@/components/TopLayer';
import { useAppDialog } from '@/components/AppDialog';

interface ExtendedAppUser extends AppUser {
  join_date?: string;
  career_start_date?: string;
  work_status?: '근무중' | '휴무' | string;
}

// 서버의 로그인 쿠키까지 지워야 완전히 로그아웃됩니다. (네트워크 오류여도 화면은 로그아웃)
const clearServerSession = async () => {
  clearMyScheduleCache();
  try {
    await fetch('/api/auth/logout', { method: 'POST', keepalive: true });
  } catch {
    // 쿠키는 다음 06:00에 자동 만료됩니다.
  }
};

export default function MainPage() {
  const appDialog = useAppDialog();
  const router = useRouter();
  const [currentUser, setCurrentUser] = useState<ExtendedAppUser | null>(null);
  const noticeBoardUser = useMemo(() => {
    if (!currentUser) return undefined;
    return { id: currentUser.id, name: currentUser.name, email: currentUser.email };
  }, [currentUser?.id, currentUser?.name, currentUser?.email]);
   const [mainTab, setMainTab] = useState<'NOTICE' | 'TASKS' | 'INVENTORY' | 'SHIP' | 'EDUCATION' | 'HR' | 'SHIP_LOCATION' | 'VEHICLE' | 'SCHEDULE'>('NOTICE');
  const mainTabRef = useRef(mainTab);
  mainTabRef.current = mainTab;

  const [inventoryList, setInventoryList] = useState<InventoryItem[]>([]);
  const [inventoryLogs, setInventoryLogs] = useState<InventoryLog[]>([]);
  const [loadingInventory, setLoadingInventory] = useState(false);
  const [showMinStockAlert, setShowMinStockAlert] = useState(false);
  const [lowStockItems, setLowStockItems] = useState<InventoryItem[]>([]);
  // [보류] 관리자 자재 '사용 | 관리' 전환용 상태 (현재 화면에서는 숨김)
  // const [materialAdminView, setMaterialAdminView] = useState<'USE' | 'MANAGE'>('USE');

  const [educations, setEducations] = useState<Education[]>([]);
  const [eduRecords, setEduRecords] = useState<EducationRecord[]>([]);
  const [loadingEdu, setLoadingEdu] = useState(false);

  const hasLoadedInventoryRef = useRef(false);
  const hasLoadedEducationRef = useRef(false);

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const showCenterToast = (msg: string) => {
  setToastMessage(msg);
  setTimeout(() => {
    setToastMessage(null);
  }, 2500);
};
  const [showExitModal, setShowExitModal] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [myScheduleOpen, setMyScheduleOpen] = useState(false);
  const [shipMonitorOn, setShipMonitorOn] = useState(false);
  // 근무표: 로그인 한 번에 한 번만 받아 휴대폰에 저장하고, 오늘 근무중/휴무는 저장된 내용으로 판정합니다.
  const [mySchedule, setMySchedule] = useState<MyMonth | null>(null);
  const applyMySchedule = useCallback((data: MyMonth) => {
    setMySchedule((prev) => (prev && prev.month === todayKey().slice(0, 7) && data.month !== prev.month ? { ...prev, manager: data.manager } : data));
    const status = todayStatusOf(data);
    if (status) setCurrentUser((prev) => (prev && prev.work_status !== status ? { ...prev, work_status: status } : prev));
  }, []);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [procedureAiOpen, setProcedureAiOpen] = useState(false);
  const [pushSettingsOpen, setPushSettingsOpen] = useState(false);
  const [pushSettingsEnabled, setPushSettingsEnabled] = useState(true);
// 시각·문구는 화면에서 고치지 않고, 서버에 저장된 값을 그대로 다시 보냅니다. (설정 API 형식 유지용)
const [pushSettingsHour, setPushSettingsHour] = useState('07');
const [pushSettingsMinute, setPushSettingsMinute] = useState('30');
const [pushNotificationTitle, setPushNotificationTitle] = useState('통합 현장 관리');
const [pushNotificationBody, setPushNotificationBody] = useState(
  '오늘 배정된 업무가 있습니다. 앱에서 확인해 주세요.'
);
const [pushSettingsLoading, setPushSettingsLoading] = useState(false);
const [pushTestLoading, setPushTestLoading] = useState(false);
const [pushTestMessage, setPushTestMessage] = useState("");

const [pushSettingsSaving, setPushSettingsSaving] = useState(false);

const [hrLaunchAction, setHrLaunchAction] = useState<'self-edit' | 'my-team' | 'dormitory' | null>(null);

  // 기숙사 현황 등록 여부 상태 (Supabase 호출 최소화를 위해 로그인 직후 1회만 체크)
  const [isDormitoryUser, setIsDormitoryUser] = useState(false);

  const [hasUnreadNotice, setHasUnreadNotice] = useState(false);
  // 상단 학사모 아이콘 표시용: 오늘 이후 교육·이벤트의 새 일정 여부와 오늘 본인 교육 여부
  const [hasNewSchedule, setHasNewSchedule] = useState(false);
  const [hasMyEducationToday, setHasMyEducationToday] = useState(false);

  // 직원 로그인 직후: 공지 팝업 → (닫기 / 오늘 하루 보지 않기) → 안전확인서 순서로 진행합니다.
  // noticeGateDone 이 true 가 되어야 직원 업무 화면이 안전확인서를 띄웁니다.
  const [noticeGateDone, setNoticeGateDone] = useState(false);
  const [showLoginNotice, setShowLoginNotice] = useState(false);
  const [loginNotice, setLoginNotice] = useState<any | null>(null);
  const [navNewFlags, setNavNewFlags] = useState<Record<string, boolean>>({});

  const normalizedRole = String(currentUser?.role || '').trim().toUpperCase();
  const isAdmin = normalizedRole === 'ADMIN';

const handleTestPush = async () => {
  if (pushTestLoading) return;

  setPushTestLoading(true);
  setPushTestMessage("");

  try {
    const response = await fetch('/api/push/test', {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
    });

    const result = await response.json();

    if (!response.ok || !result.success) {
      throw new Error(result.error || '테스트 푸시 발송에 실패했습니다.');
    }

    setPushTestMessage('테스트 푸시 발송을 요청했습니다. 기기를 확인해 주세요.');
  } catch (error) {
    console.error('[Push Test] 발송 오류:', error);

    setPushTestMessage(
      error instanceof Error
        ? error.message
        : '테스트 푸시 발송에 실패했습니다.'
    );
  } finally {
    setPushTestLoading(false);
  }
};

  // 푸시 알림 설정 저장
const handleSavePushSettings = async () => {
  if (pushSettingsSaving || pushSettingsLoading) return;

  setPushSettingsSaving(true);

  try {
    const response = await fetch('/api/push/settings', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        enabled: pushSettingsEnabled,
        send_time: `${pushSettingsHour}:${pushSettingsMinute}`,
        notification_title: pushNotificationTitle.trim(),
        notification_body: pushNotificationBody.trim(),
      }),
    });

    const result = await response.json();

    if (!response.ok || !result.success) {
      throw new Error(result.error || '설정 저장에 실패했습니다.');
    }

    setPushSettingsOpen(false);
    showCenterToast('푸시 알림 설정이 저장되었습니다.');
  } catch (error) {
    console.error('[Push Settings] 저장 오류:', error);

    appDialog.alert(
      '저장 실패',
      error instanceof Error
        ? error.message
        : '푸시 알림 설정 저장에 실패했습니다.'
    );
  } finally {
    setPushSettingsSaving(false);
  }
};
  // 푸시 알림 설정 불러오기
useEffect(() => {
  if (!pushSettingsOpen || !isAdmin) return;

  let cancelled = false;

  const loadPushSettings = async () => {
    setPushSettingsLoading(true);

    try {
      const response = await fetch('/api/push/settings', {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      });

      const result = await response.json();

      if (!response.ok || !result.success) {
        throw new Error(result.error || '설정을 불러오지 못했습니다.');
      }

      if (cancelled) return;

      const settings = result.settings;

      if (settings) {
        setPushSettingsEnabled(settings.enabled === true);

        const [hour, minute] = String(settings.send_time || '07:30')
          .slice(0, 5)
          .split(':');

        setPushSettingsHour(hour || '07');
        setPushSettingsMinute(minute || '30');

        setPushNotificationTitle(
          settings.notification_title || '통합 현장 관리'
        );

        setPushNotificationBody(
          settings.notification_body ||
          '오늘 배정된 업무가 있습니다. 앱에서 확인해 주세요.'
        );
      }
    } catch (error) {
      if (!cancelled) {
        console.error('[Push Settings] 불러오기 오류:', error);
      }
    } finally {
      if (!cancelled) {
        setPushSettingsLoading(false);
      }
    }
  };

  loadPushSettings();

  return () => {
    cancelled = true;
  };
}, [pushSettingsOpen, isAdmin]);  
  const isInitializedRef = useRef(false);

  const lastNoticeCheckRef = useRef(0);
  // 공지 게시판(NoticeBoard)과 같은 저장 키를 사용합니다. (여기서 숨기거나 읽으면 게시판에서도 동일하게 반영)
  const checkUnreadNotices = useCallback(async (userKey: string, force = false) => {
    // 화면 복귀가 잦아도 5분 안에는 다시 조회하지 않습니다.
    if (!force && Date.now() - lastNoticeCheckRef.current < 5 * 60 * 1000) return;
    lastNoticeCheckRef.current = Date.now();
    try {
      const { data, error } = await supabase
        .from('notices')
        .select('id')
        .order('created_at', { ascending: false })
        .limit(30);

      if (error) throw error;

      if (data && data.length > 0) {
        const unreadExists = data.some((notice) => {
          const isRead = localStorage.getItem(`notice_read_${userKey}_${notice.id}`);
          return !isRead;
        });
        setHasUnreadNotice(unreadExists);
      } else {
        setHasUnreadNotice(false);
      }
    } catch (err) {
      console.error('공지 읽음 상태 확인 실패:', err);
    }
  }, []);

  // 직원 로그인 직후 1회: 공지 조회를 '한 번'으로 합칩니다. (읽음 표시 판단 + 중요공지 팝업)
  // 최근 30건만 가져오며, 팝업에는 그중 중요(is_pinned) 공지의 가장 최근 1건만 사용합니다.
  const loadLoginNotice = useCallback(async (userKey: string) => {
    lastNoticeCheckRef.current = Date.now();
    try {
      const { data, error } = await supabase
        .from('notices')
        .select('id, title, content, author_name, is_pinned, created_at, updated_at')
        .order('created_at', { ascending: false })
        .limit(30);
      if (error) throw error;

      const list = (data || []) as any[];
      setHasUnreadNotice(list.some((n) => !localStorage.getItem(`notice_read_${userKey}_${n.id}`)));

      const target = list.find((n) => n.is_pinned === true || n.is_pinned === 'true') || null;
      let hiddenToday = false;
      if (target) {
        try {
          hiddenToday = localStorage.getItem(`notice_hide_until_${userKey}_${target.id}`) === new Date().toDateString();
        } catch {
          // 저장소를 쓸 수 없으면 팝업을 그대로 표시합니다.
        }
      }
      if (target && !hiddenToday) {
        setLoginNotice(target);
        setShowLoginNotice(true);
      } else {
        setNoticeGateDone(true);
      }
    } catch (err) {
      console.error('공지 불러오기 실패:', err);
      setNoticeGateDone(true);
    }
  }, []);

  const closeLoginNotice = (hideToday = false) => {
    if (loginNotice && currentUser) {
      const userKey = String(currentUser.id || currentUser.email || currentUser.name || 'guest');
      try {
        if (hideToday) localStorage.setItem(`notice_hide_until_${userKey}_${loginNotice.id}`, new Date().toDateString());
        localStorage.setItem(`notice_board_read_notice_${userKey}_${loginNotice.id}`, loginNotice.updated_at || loginNotice.created_at || new Date().toISOString());
      } catch {
        // 저장소 사용이 제한되면 이번 접속에서만 닫힙니다.
      }
    }
    setShowLoginNotice(false);
    setNoticeGateDone(true);
  };

  // 로그인한 사용자가 기숙사 현황에 등록되어 있는지 확인하는 함수 (Supabase 호출 최소화)
  // 계정 메뉴의 '공과금 납입' 표시에만 쓰이므로, 계정 메뉴를 처음 열 때 한 번만 조회합니다.
  const dormitoryCheckedForRef = useRef('');
  const checkDormitoryMembership = useCallback(async (userId: string) => {
    if (!userId || dormitoryCheckedForRef.current === userId) return;
    dormitoryCheckedForRef.current = userId;
    try {
      const { data, error } = await supabase
        .from('dormitory_records')
        .select('id')
        .eq('user_id', userId)
        .maybeSingle();

      if (error) throw error;
      setIsDormitoryUser(Boolean(data));
    } catch (err) {
      dormitoryCheckedForRef.current = ''; // 실패하면 다음에 메뉴를 열 때 다시 조회
      console.error('기숙사 멤버십 확인 실패:', err);
      setIsDormitoryUser(false);
    }
  }, []);

  const fetchInventory = useCallback(async () => {
    setLoadingInventory(true);
    try {
      const { data, error } = await supabase.from('inventory').select('*').order('code', { ascending: true });
      if (error) throw error;
      const list: InventoryItem[] = data || [];
      hasLoadedInventoryRef.current = true;
      setInventoryList(list);

      const lows = list.filter(i => i.type === '소모성' && i.quantity <= i.min_quantity);
      if (lows.length > 0) {
        setLowStockItems(lows);
        setShowMinStockAlert(true);
      }
    } catch (err: any) {
      console.error('자재 목록 불러오기 실패:', err);
    } finally {
      setLoadingInventory(false);
    }
  }, []);

  const fetchInventoryLogs = useCallback(async () => {
    try {
      const { data, error } = await supabase.from('inventory_logs').select('*').order('created_at', { ascending: false }).limit(20);
      if (error) throw error;
      setInventoryLogs(data || []);
    } catch (err: any) {
      console.error('이력 목록 불러오기 실패:', err);
    }
  }, []);

  const fetchEducations = useCallback(async () => {
    try {
      setLoadingEdu(true);
      const { data, error } = await supabase
        .from('educations')
        .select('*')
        .order('created_at', { ascending: false });

      if (error) throw error;
      
      hasLoadedEducationRef.current = true;
      const list = (data || []).map((e: any) => ({
        ...e,
        edu_date: e.edu_date || e.created_at?.split('T')[0] || new Date().toISOString().split('T')[0]
      }));
      
      setEducations(list);
    } catch (err: any) {
      console.error('교육 목록 불러오기 실패:', err);
    } finally {
      setLoadingEdu(false);
    }
  }, []);

  const fetchEducationRecords = useCallback(async () => {
    try {
      const { data, error } = await supabase.from('education_records').select('*');
      if (error) throw error;
      setEduRecords(data || []);
    } catch (err: any) {
      console.error('교육 이수 기록 불러오기 실패:', err);
    }
  }, []);

  useEffect(() => {
    let lastBackPressTime = 0;

    window.history.pushState(null, '', window.location.href);

    const handlePopState = () => {
      const currentTime = new Date().getTime();

      if (showExitModal) {
        window.history.pushState(null, '', window.location.href);
        return;
      }

      window.history.pushState(null, '', window.location.href);

      const backEvent = new CustomEvent('app-back', {
        detail: { handled: false }
      });

      window.dispatchEvent(backEvent);

      if (backEvent.detail?.handled) {
        lastBackPressTime = currentTime;
        return;
      }

      if (currentTime - lastBackPressTime < 500) {
        return;
      }

      lastBackPressTime = currentTime;
      setShowExitModal(true);
    };

    window.addEventListener('popstate', handlePopState);

    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, [showExitModal]);

  useEffect(() => {
    if (isInitializedRef.current) return;
    isInitializedRef.current = true;

    const initAuthAndData = async () => {
      try {
        const { data: { user: authUser } } = await supabase.auth.getUser();
        const userJson = localStorage.getItem('currentUser');
        let localUser: ExtendedAppUser | null = userJson ? JSON.parse(userJson) : null;

        if (!authUser && !localUser) {
          router.replace('/login');
          return;
        }

        // 06:00이 지나 서버 로그인이 만료됐으면 다시 로그인합니다. 네트워크 오류일 때는 그대로 진행합니다.
        const sessionStatus = await fetch('/api/auth/refresh', { method: 'POST' }).then(res => res.status).catch(() => 0);
        if (sessionStatus === 401) {
          await supabase.auth.signOut();
          localStorage.removeItem('currentUser');
          localStorage.removeItem('login_timestamp');
          localStorage.removeItem('last_activity_timestamp');
          router.replace('/login');
          return;
        }

        let targetUser = localUser;
        const lookupKey = authUser?.id || localUser?.id;
        const lookupEmail = authUser?.email || localUser?.email;

        if (lookupKey || lookupEmail) {
          // 비밀번호 해시, 생년월일 등이 브라우저로 내려오지 않도록 필요한 열만 조회합니다.
          let query = supabase.from('app_users')
            .select('id, name, role, email, join_date, career_start_date, work_status, department, job_title, is_suspended');

          const hasKey = lookupKey && lookupKey !== 'undefined';
          const hasEmail = lookupEmail && lookupEmail !== 'undefined';

          if (hasKey && hasEmail) {
            query = query.or(`id.eq.${lookupKey},email.eq.${lookupEmail}`);
          } else if (hasKey) {
            query = query.eq('id', lookupKey);
          } else if (hasEmail) {
            query = query.eq('email', lookupEmail);
          }

          const { data: appUserData } = await query.maybeSingle();

          // 이미 로그인한 상태에서 정지된 계정은 다시 들어올 때 로그아웃
          if (appUserData?.is_suspended) {
            await clearServerSession();
            await supabase.auth.signOut();
            localStorage.removeItem('currentUser');
            localStorage.removeItem('login_timestamp');
            localStorage.removeItem('last_activity_timestamp');
            router.replace('/login');
            return;
          }

          if (appUserData) {
            targetUser = {
              id: appUserData.id,
              name: appUserData.name || localUser?.name || '사용자',
              role: String(appUserData.role || localUser?.role || 'USER').trim().toUpperCase(),
              email: appUserData.email || authUser?.email,
              join_date: appUserData.join_date,
              career_start_date: appUserData.career_start_date,
              work_status: appUserData.work_status === '휴무' ? '휴무' : '근무중',
              department: appUserData.department,
              job_title: appUserData.job_title
            } as ExtendedAppUser;
            
            localStorage.setItem('currentUser', JSON.stringify(targetUser));
          }
        }

        
if (!targetUser) {
  router.replace('/login');
  return;
}


        setCurrentUser(targetUser);

        setMainTab('TASKS');

        const userKey = targetUser.id || targetUser.email || targetUser.name || 'guest';
        const loginIsAdmin = String(targetUser.role || '').trim().toUpperCase() === 'ADMIN';
        if (loginIsAdmin) setNoticeGateDone(true);
        if (loginIsAdmin) await checkUnreadNotices(String(userKey));
        else await loadLoginNotice(String(userKey));

      } catch (e) {
        console.error('세션 및 인증 초기화 실패:', e);
        localStorage.removeItem('currentUser');
        router.replace('/login');
      }
    };

    initAuthAndData();
  }, [router, checkUnreadNotices, loadLoginNotice]);

  useEffect(() => {
    if (accountMenuOpen && currentUser?.id) void checkDormitoryMembership(String(currentUser.id));
  }, [accountMenuOpen, currentUser?.id, checkDormitoryMembership]);

  useEffect(() => {
    if (!currentUser) return;

    if (mainTab === 'INVENTORY' && !hasLoadedInventoryRef.current) {
      fetchInventory();
      // 이력은 관리자 화면에서만 사용
      if (isAdmin) fetchInventoryLogs();
    } else if (mainTab === 'EDUCATION' && !hasLoadedEducationRef.current) {
      fetchEducations();
      fetchEducationRecords();
    }
  }, [mainTab, currentUser, isAdmin, fetchInventory, fetchInventoryLogs, fetchEducations, fetchEducationRecords]);

  useEffect(() => {
    if (!currentUser) return;

    const userKey = currentUser.id || currentUser.email || currentUser.name || 'guest';
    let noticeCheckTimer: ReturnType<typeof setTimeout> | null = null;
    let inventoryRefreshTimer: ReturnType<typeof setTimeout> | null = null;
    let educationRefreshTimer: ReturnType<typeof setTimeout> | null = null;

    const schedule = (
      timer: ReturnType<typeof setTimeout> | null,
      callback: () => void
    ) => {
      if (timer) clearTimeout(timer);
      return setTimeout(callback, 300);
    };

    const scheduleUnreadCheck = () => {
      noticeCheckTimer = schedule(noticeCheckTimer, () => {
        if (!document.hidden) checkUnreadNotices(String(userKey));
      });
    };

    const handleVisibilityChange = () => {
      if (!document.hidden) scheduleUnreadCheck();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    const globalChannel = supabase
      .channel('app-global-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notices' }, () => {
        // 화면이 가려져 있어도 변경 사실은 기억해 두고, 돌아왔을 때 바로 확인합니다.
        lastNoticeCheckRef.current = 0;
        if (document.hidden) return;
        setNavNewFlags(prev => ({ ...prev, NOTICE: true }));
        scheduleUnreadCheck();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks' }, () => {
        if (document.hidden) return;
        setNavNewFlags(prev => ({ ...prev, TASKS: true }));
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory' }, () => {
        if (document.hidden) return;
        setNavNewFlags(prev => ({ ...prev, INVENTORY: true }));
        if (mainTabRef.current === 'INVENTORY') {
          inventoryRefreshTimer = schedule(inventoryRefreshTimer, () => fetchInventory());
        }
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'educations' }, () => {
        if (document.hidden) return;
        setNavNewFlags(prev => ({ ...prev, EDUCATION: true }));
        if (mainTabRef.current === 'EDUCATION') {
          educationRefreshTimer = schedule(educationRefreshTimer, () => fetchEducations());
        }
      })
      .subscribe();

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (noticeCheckTimer) clearTimeout(noticeCheckTimer);
      if (inventoryRefreshTimer) clearTimeout(inventoryRefreshTimer);
      if (educationRefreshTimer) clearTimeout(educationRefreshTimer);
      supabase.removeChannel(globalChannel as any);
    };
  }, [currentUser, checkUnreadNotices, fetchInventory, fetchEducations]);

  // 상단 학사모 아이콘: 앱을 열 때 한 번만, 오늘 이후 일정의 필요한 열만 조회합니다. (Supabase 호출 최소화)
  const scheduleUserId = currentUser ? String(currentUser.id || currentUser.name || '') : '';
  const scheduleUserName = String(currentUser?.name || '').trim().toLowerCase();
  const scheduleCheckedForRef = useRef('');
  useEffect(() => {
    if (!scheduleUserId || scheduleCheckedForRef.current === scheduleUserId) return;
    scheduleCheckedForRef.current = scheduleUserId;

    const checkSchedules = async () => {
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
      const [eduResult, eventResult] = await Promise.all([
        supabase.from('educations').select('edu_date, assigned_workers, created_at, updated_at').gte('edu_date', today),
        supabase.from('events').select('created_at, updated_at').gte('event_date', today),
      ]);
      if (eduResult.error) console.error('교육 일정 확인 실패:', eduResult.error.message);
      if (eventResult.error) console.error('이벤트 일정 확인 실패:', eventResult.error.message);
      const educationRows = eduResult.data || [];

      // 교육 화면과 같은 기준으로, 당일 18시가 지나면 표시하지 않습니다.
      const isBeforeCutoff = Date.now() < new Date(`${today}T18:00:00+09:00`).getTime();
      setHasMyEducationToday(isBeforeCutoff && educationRows.some((edu) =>
        String(edu.edu_date).slice(0, 10) === today &&
        Array.isArray(edu.assigned_workers) &&
        edu.assigned_workers.some((name: unknown) => String(name || '').trim().toLowerCase() === scheduleUserName)
      ));

      try {
        const seenKey = `education_header_seen_${scheduleUserId}`;
        const seenAt = Number(localStorage.getItem(seenKey) || '0');
        if (!seenAt) {
          // 처음 사용하는 기기에서는 기존 일정을 새 일정으로 보지 않습니다.
          localStorage.setItem(seenKey, String(Date.now()));
          return;
        }
        setHasNewSchedule([...educationRows, ...(eventResult.data || [])].some((row) =>
          new Date(row.updated_at || row.created_at || 0).getTime() > seenAt
        ));
      } catch {
        // 저장소를 쓸 수 없으면 새 일정 표시는 하지 않습니다.
      }
    };

    void checkSchedules();
  }, [scheduleUserId, scheduleUserName]);

  // 교육·이벤트 화면을 열면(상단 아이콘·하단 메뉴 모두) 새 일정 표시를 지웁니다.
  useEffect(() => {
    if (mainTab !== 'EDUCATION' || !scheduleUserId) return;
    try {
      localStorage.setItem(`education_header_seen_${scheduleUserId}`, String(Date.now()));
    } catch {
      // 저장소를 쓸 수 없으면 이번 접속에서만 지워집니다.
    }
    setHasNewSchedule(false);
  }, [mainTab, scheduleUserId]);

  const scheduleAlert = hasNewSchedule || hasMyEducationToday || Boolean(navNewFlags.EDUCATION);
  const scheduleAlertTitle = hasMyEducationToday
    ? '오늘 본인 교육이 있습니다.'
    : scheduleAlert ? '새 교육·이벤트 일정이 있습니다.' : '교육·이벤트';

  const markNavigationAsRead = (tabId: string) => {
    setNavNewFlags((prev) => ({ ...prev, [tabId]: false }));
  };

  const openHrAction = (action: 'self-edit' | 'my-team' | 'dormitory') => {
    setAccountMenuOpen(false);
    setHrLaunchAction(action);
    setMainTab('HR');
  };

  const handleLogout = async () => {
    setAccountMenuOpen(false);
    await clearServerSession();
    await supabase.auth.signOut();
    localStorage.removeItem('currentUser');
    localStorage.removeItem('login_timestamp');
    localStorage.removeItem('last_activity_timestamp');
    router.replace('/login');
  };

 
  
  // 매일 오전 06:00(KST) 자동 로그아웃
  useEffect(() => {
    if (!currentUser) return;

    let logoutTimer: ReturnType<typeof setTimeout> | null = null;
    let logoutStarted = false;

    // 화면을 연 시점의 다음 06:00으로 고정합니다. (매번 새로 계산하면 06:00이 되는 순간 다음 날로 넘어감)
    const logoutAt = nextLogoutTime();

    const clearLogoutTimer = () => {
      if (logoutTimer) {
        clearTimeout(logoutTimer);
        logoutTimer = null;
      }
    };

    const logoutAtSix = async () => {
      if (logoutStarted) return;

      logoutStarted = true;
      clearLogoutTimer();
      setAccountMenuOpen(false);

      await supabase.auth.signOut();

      localStorage.removeItem('currentUser');
      localStorage.removeItem('login_timestamp');
      localStorage.removeItem('last_activity_timestamp');

      router.replace('/login');
    };

    const checkAndSchedule = () => {
      if (logoutStarted) return;

      clearLogoutTimer();

      const remaining = logoutAt - Date.now();

      if (remaining <= 0) {
        void logoutAtSix();
        return;
      }

      logoutTimer = setTimeout(() => {
        checkAndSchedule();
      }, remaining);
    };

    const handleVisibilityOrFocus = () => {
      if (!document.hidden) {
        checkAndSchedule();
      }
    };

    checkAndSchedule();

    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);

    return () => {
      clearLogoutTimer();
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
    };
  }, [currentUser?.id]);

  const confirmExitApp = async () => {
    setShowExitModal(false);
    await clearServerSession();
    await supabase.auth.signOut();
    localStorage.removeItem('currentUser');
    localStorage.removeItem('login_timestamp');
    localStorage.removeItem('last_activity_timestamp');
    router.replace('/login');
  };

  const cancelExitApp = () => {
    setShowExitModal(false);
    window.history.pushState(null, '', window.location.href);
  };

  const myScheduleUserId = String(currentUser?.id || '');
  useEffect(() => {
    if (!SCHEDULE_ENABLED || !myScheduleUserId) return;
    loadMyMonth(myScheduleUserId).then(applyMySchedule).catch((error) => console.warn('근무표 조회 실패:', error?.message || error));
  }, [myScheduleUserId, applyMySchedule]);

  // 압력 모니터링 메뉴는 관리자와, 근무표에서 지금 배에 근무 중인 사람에게만 보입니다. 메뉴를 열 때만 확인합니다.
  const toggleAccountMenu = () => {
    setAccountMenuOpen(!accountMenuOpen);
    if (!SHIP_MONITOR_ENABLED || accountMenuOpen || isAdmin) return;
    fetch('/api/ship-monitor?menu', { credentials: 'include', cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((result) => setShipMonitorOn(result?.show === true))
      .catch(() => setShipMonitorOn(false));
  };

  const handleOwnWorkStatusChange = async (status: '근무중' | '휴무') => {
    if (!currentUser) return;

    const currentStatus = currentUser.work_status === '휴무' ? '휴무' : '근무중';
    if (currentStatus === status) {
      setAccountMenuOpen(false);
      return;
    }

    try {
      if (mySchedule && todayStatusOf(mySchedule)) {
        // 오늘 근무표가 있으면 근무표 기록에 저장합니다. 근무표와 같은 상태로 돌아가면 따로 정한 내용을 지웁니다.
        const date = todayKey();
        const base = mySchedule.off.includes(date) ? '휴무' : mySchedule.row?.days[String(Number(date.slice(8)))] || '';
        const sameAsSchedule = !!base && isOffCode(base) === (status === '휴무');
        const { leave } = await callScheduleApi<{ leave: Leave | null }>('leave', { date, kind: sameAsSchedule ? null : status === '휴무' ? '휴무' : '근무' });
        const next = { ...mySchedule, leaves: [...mySchedule.leaves.filter((item) => item.date !== date), ...(leave ? [leave] : [])] };
        setMySchedule(next);
        saveMyMonth(String(currentUser.id), next);
      } else {
        await callHrUsersApi({ action: 'update', id: String(currentUser.id), changes: { work_status: status } });
      }

      setCurrentUser((prev) => {
        if (!prev) return prev;
        const updated = { ...prev, work_status: status };
        localStorage.setItem('currentUser', JSON.stringify(updated));
        return updated;
      });
      setAccountMenuOpen(false);
    } catch (error: any) {
      console.error('근무 상태 변경 실패:', error?.message || error);
      appDialog.alert('근무 상태 저장 실패', `근무 상태를 저장하지 못했습니다.\n${error?.message || '잠시 후 다시 시도해주세요.'}`);
    }
  };

  if (!currentUser) return null;

  const companyCareer = calculateCareerDetails(currentUser.join_date);
  const totalCareer = calculateCareerDetails(currentUser.career_start_date);

  // 관리자: 자주 쓰는 메뉴는 하단에 바로, 나머지는 '더보기'
  const adminMainItems = [
    { id: 'TASKS', label: '업무', icon: ListTodo },
    { id: 'INVENTORY', label: '자재', icon: Package },
    { id: 'VEHICLE', label: '차량', icon: CarFront },
    ...(SCHEDULE_MENU_ENABLED ? [{ id: 'SCHEDULE', label: '근무표', icon: CalendarDays }] : []),
  ];
  // 교육·이벤트는 상단 학사모 아이콘으로 들어갑니다. (직원 메뉴도 동일)
  const adminMoreItems = [
    { id: 'NOTICE', label: '게시판', icon: Bell },
    { id: 'SHIP', label: '호선 현황', icon: Anchor },
    { id: 'HR', label: '인사 관리', icon: Users },
  ];
  const menuItems = [...adminMainItems, ...adminMoreItems];

  const employeeMenuItems = [
  { id: 'TASKS', label: '업무', icon: ListTodo },
  { id: 'VEHICLE', label: '차량', icon: CarFront },
  { id: 'SHIP_LOCATION', label: '호선 위치', icon: Ship },
  //{ id: 'INVENTORY', label: '자재', icon: Package },
];

  const employeeBottomMenuItems = [
  { id: 'TASKS', label: '업무', icon: ListTodo },
  { id: 'VEHICLE', label: '차량', icon: CarFront },
  { id: 'SHIP_LOCATION', label: '호선 위치', icon: Ship },
  //{ id: 'INVENTORY', label: '자재', icon: Package },
];

const desktopMenuItems = isAdmin
  ? menuItems
  : employeeMenuItems;

const bottomMenuItems = isAdmin
  ? adminMainItems
  : employeeBottomMenuItems;

  return (
    <div className="min-h-screen bg-[#F5F6F8] text-[#1F2937] flex flex-col pb-20 md:pb-0 font-sans relative isolate">
      {/* 배경 사진: 로그인 화면과 같은 방식. 진하기는 opacity 값으로 조절 (0.2~0.35 권장) */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 -z-10 bg-cover bg-center"
        style={{ backgroundImage: "url('/mainmenu.webp')", opacity: 0.3 }}
      />
      {appDialog.dialog}
      <header className="isolate border-b border-white/70 sticky top-0 z-30 shadow-2xs">
        {/* 유리 효과는 뒤쪽 층에만 줍니다. 요소 자체에 backdrop-blur를 주면 안쪽 팝업(fixed)이 화면이 아니라 이 요소 안에 갇힙니다. */}
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 bg-white/55 backdrop-blur-md" />
        <div className="relative max-w-full mx-auto px-2 sm:px-6 lg:px-8 h-14 flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            <div className="hidden sm:block bg-[#243B5A] p-2 rounded-lg text-white shadow-xs">
              <Layers className="h-4 w-4 sm:h-5 sm:w-5" />
            </div>
            <div>
              <h1 className="text-sm sm:text-base font-bold text-[#1F2937] tracking-tight leading-none break-keep">
                통합현장<wbr />관리 <span className="hidden sm:inline text-[#243B5A]">SYSTEM</span>
              </h1>
              <span className="text-2xs text-[#64748B] hidden sm:inline-block">Enterprise Field Management</span>
            </div>
          </div>

          <div className="flex items-center space-x-1.5 sm:space-x-3">
            <div className="hidden lg:flex items-center space-x-2 text-xs">
              {companyCareer && (
                <div className="flex items-center space-x-1.5 bg-[#F5F6F8] text-[#1F2937] px-2.5 py-1 rounded-md border border-[#E2E5E9]">
                  <Calendar className="h-3.5 w-3.5 text-[#243B5A]" />
                  <span>자사근속: <strong className="text-[#243B5A]">{companyCareer}</strong></span>
                </div>
              )}
              {totalCareer && (
                <div className="flex items-center space-x-1.5 bg-[#F5F6F8] text-[#1F2937] px-2.5 py-1 rounded-md border border-[#E2E5E9]">
                  <Briefcase className="h-3.5 w-3.5 text-[#243B5A]" />
                  <span>총 경력: <strong className="text-[#243B5A]">{totalCareer}</strong></span>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setMainTab('NOTICE')}
              className={`md:hidden flex items-center justify-center p-2 rounded-lg border transition shrink-0 ${
                hasUnreadNotice 
                  ? 'bg-red-50 text-red-600 border-red-200' 
                  : 'bg-sky-50 text-sky-400 border-sky-200'
              }`}
              title={hasUnreadNotice ? '읽지 않은 새 공지가 있습니다.' : '모든 공지를 확인했습니다.'}
              aria-label="게시판"
            >
              <Bell className="h-4 w-4" />
            </button>
            {!isAdmin && (
              <button
                type="button"
                onClick={() => setMainTab('NOTICE')}
                className={`hidden md:flex items-center justify-center p-2 rounded-lg border transition shrink-0 ${
                  hasUnreadNotice
                    ? 'bg-red-50 text-red-600 border-red-200'
                    : 'bg-sky-50 text-sky-400 border-sky-200'
                }`}
                title={hasUnreadNotice ? '읽지 않은 새 공지가 있습니다.' : '모든 공지를 확인했습니다.'}
                aria-label="게시판"
              >
                <Bell className="h-4 w-4" />
              </button>
            )}
            
            <button
              type="button"
              onClick={() => { setMainTab('EDUCATION'); markNavigationAsRead('EDUCATION'); setMoreMenuOpen(false); }}
              className={`flex items-center justify-center p-2 rounded-lg border transition shrink-0 cursor-pointer ${
                mainTab === 'EDUCATION'
                  ? 'bg-[#243B5A] text-white border-[#243B5A]'
                  : scheduleAlert
                    ? 'bg-red-50 text-red-600 border-red-200'
                    : 'bg-sky-50 text-sky-400 border-sky-200'
              }`}
              aria-current={mainTab === 'EDUCATION' ? 'page' : undefined}
              title={scheduleAlertTitle}
              aria-label={scheduleAlert ? `교육·이벤트 (${scheduleAlertTitle})` : '교육·이벤트'}
            >
              <GraduationCap className="h-4 w-4" />
            </button>

            {(!PROCEDURE_AI_ADMIN_ONLY || isAdmin) && ( // 관리자 전용 여부는 lib/procedureAccess.ts에서 바꿉니다
            <button
              type="button"
              onClick={() => setProcedureAiOpen(true)}
              className="flex items-center gap-1 px-2 py-1.5 rounded-lg border border-[#243B5A]/25 bg-[#243B5A]/10 text-[#243B5A] hover:bg-[#243B5A] hover:text-white transition shrink-0 cursor-pointer"
              title="절차서 AI 열기"
              aria-label="절차서 AI"
            >
              <Sparkles className="h-4 w-4 shrink-0" />
              <span className="text-2xs font-bold leading-none">AI</span>
            </button>
            )}
<TopNotice message={toastMessage} tone="auto" />
            {myScheduleOpen && <MySchedule userId={String(currentUser.id)} onClose={() => setMyScheduleOpen(false)} onLoaded={applyMySchedule} />}
            <div className="relative shrink-0">
              <button type="button" onClick={toggleAccountMenu} aria-expanded={accountMenuOpen} aria-haspopup="menu" className="flex items-center space-x-1.5 sm:space-x-2 bg-[#F5F6F8] px-2 sm:px-3 py-1.5 rounded-lg border border-[#E2E5E9] max-w-[170px] sm:max-w-none hover:bg-[#E9EDF2] transition">
                <ShieldCheck className="hidden sm:block h-4 w-4 text-[#243B5A] shrink-0" />
                <span className="text-xs font-semibold text-[#1F2937] truncate">{currentUser.name}</span>
                <span className={`text-2xs sm:text-2xs px-1.5 sm:px-2 py-0.5 rounded-full font-bold shrink-0 ${currentUser.work_status === '휴무' ? 'bg-blue-100 text-blue-700' : 'bg-emerald-100 text-emerald-700'}`}>{currentUser.work_status === '휴무' ? '휴무' : '근무중'}</span>
                <ChevronDown className={`hidden min-[400px]:block h-3.5 w-3.5 shrink-0 text-[#64748B] transition-transform ${accountMenuOpen ? 'rotate-180' : ''}`} />
              </button>
              {accountMenuOpen && <>
                <button type="button" aria-label="계정 메뉴 닫기" className="fixed inset-0 z-[80] cursor-default" onClick={() => setAccountMenuOpen(false)} />
                <div role="menu" className="absolute right-0 top-[calc(100%+6px)] z-[90] w-52 rounded-xl border border-[#E2E5E9] bg-white p-1.5 shadow-[0_12px_32px_rgba(15,23,42,0.18)]">
                  <div className="px-3 pt-2 pb-1 text-2xs font-bold text-[#64748B]">내 근무 상태 변경</div>
                  <div className="grid grid-cols-2 gap-1 px-1 pb-2">
                    <button type="button" role="menuitem" onClick={() => handleOwnWorkStatusChange('근무중')} className={`min-h-10 rounded-lg border px-2 py-2 text-2xs font-bold ${currentUser.work_status !== '휴무' ? 'border-emerald-300 bg-emerald-50 text-emerald-700' : 'border-[#E2E5E9] bg-white text-[#64748B]'}`}>● 근무중</button>
                    <button type="button" role="menuitem" onClick={() => handleOwnWorkStatusChange('휴무')} className={`min-h-10 rounded-lg border px-2 py-2 text-2xs font-bold ${currentUser.work_status === '휴무' ? 'border-blue-300 bg-blue-50 text-blue-700' : 'border-[#E2E5E9] bg-white text-[#64748B]'}`}>● 휴무</button>
                  </div>
                  <div className="border-t border-[#E2E5E9] pt-1">
                    {SCHEDULE_MENU_ENABLED && <button type="button" role="menuitem" onClick={() => { setAccountMenuOpen(false); setMyScheduleOpen(true); }} className="w-full min-h-11 flex items-center gap-2 rounded-lg px-3 py-2.5 text-left text-xs font-semibold text-[#1F2937] hover:bg-[#F5F6F8]"><CalendarDays className="h-4 w-4 text-[#243B5A]" /> 근무표 보기</button>}
                    {SHIP_MONITOR_ENABLED && (isAdmin || shipMonitorOn) && <button type="button" role="menuitem" onClick={() => router.push('/ship-monitor')} className="w-full min-h-11 flex items-center gap-2 rounded-lg px-3 py-2.5 text-left text-xs font-semibold text-[#1F2937] hover:bg-[#F5F6F8]"><Ship className="h-4 w-4 text-[#243B5A]" /> 압력 모니터링</button>}
                  </div>
                  <div className="border-t border-[#E2E5E9] px-1 py-2">
  <PushNotificationButton />
</div>
{isAdmin && (
  <button type="button" role="menuitem" onClick={() => router.push('/admin/login-stats')} className="w-full flex items-center gap-2 rounded-lg px-3 py-2.5 text-left text-xs font-semibold text-[#1F2937] hover:bg-[#F5F6F8]">
    <ShieldCheck className="h-4 w-4 text-[#243B5A]" /> 로그인 현황
  </button>
)}
{isAdmin && (
  <button
    type="button"
    role="menuitem"
    onClick={() => {
      setAccountMenuOpen(false);
      setPushSettingsOpen(true);
    }}
    className="w-full flex items-center gap-2 rounded-lg px-3 py-2.5 text-left text-xs font-semibold text-[#1F2937] hover:bg-[#F5F6F8]"
  >
    <Bell className="h-4 w-4 text-[#243B5A]" />
    푸시 알림 설정
  </button>
)}
                  <div className="border-t border-[#E2E5E9] pt-1">
                    <button type="button" role="menuitem" onClick={handleLogout} className="w-full flex items-center gap-2 rounded-lg px-3 py-2.5 text-left text-xs font-semibold text-[#DC2626] hover:bg-red-50"><LogOut className="h-4 w-4" /> 로그아웃</button>
                    <button type="button" role="menuitem" onClick={() => openHrAction('self-edit')} className="w-full flex items-center gap-2 rounded-lg px-3 py-2.5 text-left text-xs font-semibold text-[#1F2937] hover:bg-[#F5F6F8]"><UserRoundPen className="h-4 w-4 text-[#243B5A]" /> 개인정보 수정</button>
                    
                    {/* 기숙사 현황에 등록된 인원에게만 조건부로 노출되는 공과금 납입 메뉴 */}
                    {isDormitoryUser && (
                      <button type="button" role="menuitem" onClick={() => openHrAction('dormitory')} className="w-full flex items-center gap-2 rounded-lg px-3 py-2.5 text-left text-xs font-semibold text-[#1F2937] hover:bg-[#F5F6F8]">
                        <Home className="h-4 w-4 text-[#243B5A]" /> 공과금 납입 (기숙사)
                      </button>
                    )}

                    {String((currentUser as any).job_title || '').includes('팀장') && <button type="button" role="menuitem" onClick={() => openHrAction('my-team')} className="w-full flex items-center gap-2 rounded-lg px-3 py-2.5 text-left text-xs font-semibold text-[#1F2937] hover:bg-[#F5F6F8]"><Users className="h-4 w-4 text-[#243B5A]" /> 팀원 관리</button>}
                  </div>
                </div>
              </>}
            </div>
          </div>
        </div>
      </header>

      <div className="flex-1 max-w-full w-full mx-auto flex">
        <aside className="hidden md:block relative isolate w-48 border-r border-white/70 p-2 space-y-1 shrink-0">
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 bg-white/45 backdrop-blur-md" />
          <div className="px-3 py-2 text-2xs font-bold text-[#64748B] uppercase tracking-wider">
            통합 현장관리 Navigation
          </div>
          {desktopMenuItems.map((item) => {
            const Icon = item.icon;
            const isActive = mainTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => { setMainTab(item.id as any); markNavigationAsRead(item.id); }}
                className={`w-full flex items-center space-x-2.5 px-3 py-2.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                  isActive
                    ? 'bg-[#243B5A] text-white shadow-2xs font-bold'
                    : 'text-[#64748B] hover:bg-[#F5F6F8] hover:text-[#1F2937]'
                }`}
              >
                <Icon className={`h-4 w-4 ${isActive ? 'text-white' : 'text-[#64748B]'}`} />
                <span className="flex items-center gap-1.5">
                  <span>{item.label}</span>
                  {navNewFlags[item.id] && <span className="text-2xs font-black text-red-600 leading-none">N</span>}
                </span>
              </button>
            );
          })}
        </aside>

        <main className="flex-1 p-0 overflow-y-auto min-w-0">
          {mainTab === 'NOTICE' && (
            <NoticeBoard
              isAdmin={isAdmin}
              currentUser={noticeBoardUser}
            />
          )}

          {mainTab === 'TASKS' && (
            isAdmin ? (
              <WorkManagement
                currentUser={currentUser}
              />
            ) : (
              <WorkManagementEmployee
                currentUser={currentUser}
                safetyGateReady={noticeGateDone}
              />
            )
          )}

  {mainTab === 'VEHICLE' && isAdmin && (
            <AdminVehicleManagement currentUser={currentUser} />
          )}

  {mainTab === 'VEHICLE' && !isAdmin && (
            <VehicleManagementEmployee
              currentUser={currentUser}
            />
          )}

{mainTab === 'SHIP_LOCATION' && !isAdmin && (
  <ShipLocationEmployee />
)}

          {mainTab === 'INVENTORY' && (
            isAdmin ? (
              <div className="space-y-3">
                {/* ★ 추후 '사용' 탭을 사용할 예정입니다. 사용 탭을 다시 켜려면 이 부분만 처리하세요. (현재는 미정이라 숨김)
                    1) 이 주석의 시작 표시와 아래쪽 끝 표시를 지워 안쪽 코드를 살리고
                    2) 맨 아래 주석 처리된 닫는 괄호 줄을 일반 닫는 괄호로 바꾸고
                    3) 위쪽 materialAdminView 상태(useState)의 주석도 해제합니다.
                    사용 탭 화면 = MaterialEmployee (직원 자재 화면과 동일)
                <div className="grid grid-cols-2 gap-1 rounded-2xl bg-[#DDE3EC] p-1" role="group" aria-label="자재 화면 전환">
                  {([['USE', '사용'], ['MANAGE', '관리']] as const).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={materialAdminView === value}
                      onClick={() => setMaterialAdminView(value)}
                      className={`min-h-11 rounded-xl text-sm font-bold ${materialAdminView === value ? 'bg-white text-[#243B5A] shadow-sm' : 'text-[#475569]'}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {materialAdminView === 'USE' ? (
                  <MaterialEmployee
                    currentUser={currentUser}
                    inventoryList={inventoryList}
                    loadingInventory={loadingInventory}
                    fetchInventory={fetchInventory}
                    fetchInventoryLogs={fetchInventoryLogs}
                  />
                ) : (
                */}
                  <MaterialManagement
                    currentUser={currentUser}
                    isAdmin={isAdmin}
                    inventoryList={inventoryList}
                    inventoryLogs={inventoryLogs}
                    loadingInventory={loadingInventory}
                    showMinStockAlert={showMinStockAlert}
                    setShowMinStockAlert={setShowMinStockAlert}
                    lowStockItems={lowStockItems}
                    fetchInventory={fetchInventory}
                    fetchInventoryLogs={fetchInventoryLogs}
                  />
                {/* )} */}
              </div>
            ) : (
              <MaterialEmployee
                currentUser={currentUser}
                inventoryList={inventoryList}
                loadingInventory={loadingInventory}
                fetchInventory={fetchInventory}
                fetchInventoryLogs={fetchInventoryLogs}
              />
            )
          )}

          {mainTab === 'SHIP' && (
            <ShipInfo
              isAdmin={isAdmin}
              currentUser={{ name: currentUser.name }}
            />
          )}

          {mainTab === 'EDUCATION' && (
            <EducationManagement
              isAdmin={isAdmin}
              educations={educations}
              eduRecords={eduRecords}
              loadingEdu={loadingEdu}
              fetchEducations={fetchEducations}
              fetchEducationRecords={fetchEducationRecords}
              currentUser={{ name: currentUser.name }}
            />
          )}

          {mainTab === 'SCHEDULE' && SCHEDULE_MENU_ENABLED && isAdmin && <ScheduleManager />}

          {mainTab === 'HR' && (
            <HRManagement 
              isAdmin={isAdmin} 
              currentUserRole={currentUser.role}
              currentUser={currentUser}
              initialAction={hrLaunchAction}
              onInitialActionHandled={() => setHrLaunchAction(null)}
              onCurrentUserStatusChange={(status) => {
                setCurrentUser((prev) => {
                  if (!prev) return prev;
                  const updated = { ...prev, work_status: status };
                  localStorage.setItem('currentUser', JSON.stringify(updated));
                  return updated;
                });
              }}
            />
          )}
        </main>
      </div>

      <nav className="md:hidden fixed bottom-0 left-0 right-0 isolate border-t border-white/70 z-40 px-1 py-1.5 flex justify-between items-center shadow-lg">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 bg-white/60 backdrop-blur-md" />
        {bottomMenuItems.map((item) => {
          const Icon = item.icon;
          const isActive = mainTab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => { setMainTab(item.id as any); markNavigationAsRead(item.id); setMoreMenuOpen(false); }}
              className={`flex-1 flex flex-col items-center justify-center py-1.5 px-0.5 rounded-lg transition min-w-0 ${
                isActive ? 'text-[#243B5A] font-bold' : 'text-[#64748B] font-medium'
              }`}
            >
              <Icon className={`h-5 w-5 mb-1 shrink-0 ${isActive ? 'text-[#243B5A]' : 'text-[#64748B]'}`} />
              <span className="text-2xs sm:text-2xs leading-tight tracking-tight truncate w-full text-center">
                <span className="flex items-center justify-center gap-1">
                  <span>{item.label}</span>
                  {navNewFlags[item.id] && <span className="text-2xs font-black text-red-600 leading-none">N</span>}
                </span>
              </span>
            </button>
          );
        })}
        {isAdmin && (
          <button
            type="button"
            aria-expanded={moreMenuOpen}
            onClick={() => setMoreMenuOpen(open => !open)}
            className={`flex-1 flex flex-col items-center justify-center py-1.5 px-0.5 rounded-lg min-w-0 ${
              adminMoreItems.some(item => item.id === mainTab) ? 'text-[#243B5A] font-bold' : 'text-[#64748B] font-medium'
            }`}
          >
            <Menu className="h-5 w-5 mb-1 shrink-0" />
            <span className="flex items-center gap-1 text-2xs sm:text-2xs leading-tight">
              더보기
              {adminMoreItems.some(item => navNewFlags[item.id]) && <span className="text-2xs font-black text-red-600">N</span>}
            </span>
          </button>
        )}
      </nav>

      {isAdmin && moreMenuOpen && (
        <div className="md:hidden">
          <button type="button" aria-label="더보기 닫기" onClick={() => setMoreMenuOpen(false)} className="fixed inset-0 z-[45] bg-slate-900/30" />
          <div className="fixed inset-x-2 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-[46] grid grid-cols-2 gap-2 rounded-2xl border border-[#E2E5E9] bg-white p-3 shadow-xl">
            {adminMoreItems.map(item => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => { setMainTab(item.id as any); markNavigationAsRead(item.id); setMoreMenuOpen(false); }}
                  className={`flex min-h-16 items-center gap-2 rounded-xl border px-3 text-sm font-bold ${
                    mainTab === item.id ? 'border-[#243B5A] bg-[#243B5A] text-white' : 'border-[#E2E5E9] text-[#1F2937]'
                  }`}
                >
                  <Icon className="h-5 w-5 shrink-0" />
                  <span>{item.label}</span>
                  {navNewFlags[item.id] && <span className="text-2xs font-black text-red-600">N</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}

        
     <ProcedureAiModal
        open={procedureAiOpen && (!PROCEDURE_AI_ADMIN_ONLY || isAdmin)}
        onClose={() => setProcedureAiOpen(false)}
        isAdmin={isAdmin}
        userId={currentUser.id}
        userEmail={currentUser.email}
      />
   

      {/* 뒤로가기 종료 확인: AI 창 등 어떤 화면보다도 맨 앞에 뜹니다 */}
      <DialogCard
        open={showExitModal}
        kind="confirm"
        title="시스템 종료"
        message="시스템을 종료하고 로그아웃 하시겠습니까?"
        confirmLabel="종료"
        onClose={cancelExitApp}
        onConfirm={confirmExitApp}
      />
      {showLoginNotice && !isAdmin && loginNotice && (
        <TopLayer><div className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-900/40 p-4">
          <div role="dialog" aria-modal="true" aria-label="중요 공지 알림" className="relative flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-[#E2E5E9] bg-white text-[#1F2937] shadow-xl">
            <div className="flex shrink-0 items-center justify-between border-b border-[#E2E5E9] p-4 sm:p-5">
              <span className="inline-flex items-center gap-1 rounded-md bg-[#243B5A] px-2 py-1 text-2xs font-bold text-white">
                <Bell className="h-3 w-3" />
                중요 공지 알림
              </span>
              <button type="button" onClick={() => closeLoginNotice(false)} className="cursor-pointer p-1 text-[#64748B] hover:text-[#1F2937]" aria-label="닫기">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex-1 space-y-3 overflow-y-auto p-4 sm:p-5">
              <h2 className="text-sm font-bold sm:text-base">{String(loginNotice.title ?? '')}</h2>
              <div className="flex items-center gap-3 border-b border-[#E2E5E9] pb-2 text-2xs text-[#64748B]">
                <span>작성자: {String(loginNotice.author_name ?? '')}</span>
                <span>{String(loginNotice.created_at ?? '').slice(0, 10)}</span>
              </div>
              <div className="whitespace-pre-wrap py-2 text-xs leading-6 sm:text-sm">{String(loginNotice.content ?? '')}</div>
            </div>
            <div className="flex shrink-0 items-center justify-between border-t border-[#E2E5E9] bg-[#F5F6F8] p-4">
              <button type="button" onClick={() => closeLoginNotice(true)} className="cursor-pointer text-xs font-medium text-[#64748B] underline hover:text-[#1F2937]">
                오늘 하루 보지 않기
              </button>
              <button type="button" onClick={() => closeLoginNotice(false)} className="cursor-pointer rounded-lg bg-[#243B5A] px-5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-[#1d3049]">
                닫기
              </button>
            </div>
          </div>
        </div></TopLayer>
      )}
      {pushSettingsOpen && isAdmin && (
  <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4">
    <div className="bg-white rounded-xl max-w-sm w-full p-5 shadow-xl border border-[#E2E5E9] space-y-4">
      <div className="flex items-center space-x-3">
        <div className="p-2.5 bg-[#243B5A]/10 rounded-xl text-[#243B5A]">
          <Bell className="h-6 w-6" />
        </div>
        <div>
          <h3 className="text-sm font-bold text-[#1F2937]">푸시 알림 설정</h3>
          <p className="text-xs text-[#64748B]">테스트 발송 · 아침 일괄 알림 사용 여부</p>
        </div>
      </div>

      <div className="rounded-lg border border-[#E2E5E9] p-3 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-[#1F2937]">아침 일괄 알림</span>
          <span className="text-xs text-[#64748B]">사용 안 함 권장</span>
        </div>

        <label className="flex items-center justify-between cursor-pointer">
          <span className="text-xs text-[#475569]">매일 아침 당일 업무 요약 발송</span>
          <input
  type="checkbox"
  checked={pushSettingsEnabled}
  onChange={(e) => setPushSettingsEnabled(e.target.checked)}
  disabled={pushSettingsLoading || pushSettingsSaving}
  className="h-4 w-4 accent-[#243B5A]"
/>
        </label>

        </div>
<div className="space-y-2 pt-1">
  <button
    type="button"
    onClick={handleTestPush}
    disabled={pushTestLoading || pushSettingsLoading || pushSettingsSaving}
    className="w-full rounded-lg border border-[#243B5A] bg-white px-4 py-2.5 text-xs font-semibold text-[#243B5A] hover:bg-[#F3F6FA] disabled:opacity-50"
  >
    {pushTestLoading ? '테스트 발송 중...' : '테스트 푸시 보내기'}
  </button>

  {pushTestMessage && (
    <p className="text-xs text-center text-[#64748B]" role="status">
      {pushTestMessage}
    </p>
  )}
</div>

<div className="flex space-x-2">
  <button
    type="button"
    onClick={() => setPushSettingsOpen(false)}
    disabled={pushSettingsSaving}
    className="flex-1 py-2.5 px-4 bg-[#F5F6F8] text-[#1F2937] hover:bg-[#E2E5E9] text-xs font-semibold rounded-lg border border-[#E2E5E9] disabled:opacity-50"
  >
    닫기
  </button>

  <button
    type="button"
    onClick={handleSavePushSettings}
    disabled={pushSettingsLoading || pushSettingsSaving}
    className="flex-1 py-2.5 px-4 bg-[#243B5A] text-white hover:bg-[#1B2F49] text-xs font-semibold rounded-lg disabled:opacity-50"
  >
    {pushSettingsSaving ? '저장 중...' : '설정 저장'}
  </button>
</div>
    </div>
        </div>
    )}
    </div>
  );
}
