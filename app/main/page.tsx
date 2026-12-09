'use client';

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
  Briefcase,
  Anchor,
  AlertCircle,
  CheckCircle2,
  Bell,
  Home,
  Ship,
  CarFront,
  Menu,
  X
} from 'lucide-react';

import { supabase } from '@/lib/supabase';
import {
  AppUser,
  Task,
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
import ShipInfo from '@/components/ShipInfo';
import ShipLocationEmployee from '@/components/ShipLocationEmployee';
import NoticeBoard from '@/components/NoticeBoard';
import { useAppDialog } from '@/components/AppDialog';

function calculateCareerDetails(startDateStr?: string) {
  if (!startDateStr) return null;

  const start = new Date(startDateStr);
  const now = new Date();

  if (isNaN(start.getTime())) return null;

  let years = now.getFullYear() - start.getFullYear();

  const isBeforeAnniversary =
    now.getMonth() < start.getMonth() ||
    (now.getMonth() === start.getMonth() && now.getDate() < start.getDate());

  if (isBeforeAnniversary && years > 0) {
    years -= 1;
  }

  const lastAnniversary = new Date(start);
  lastAnniversary.setFullYear(start.getFullYear() + years);
  const remainingDays = Math.floor(
    (now.getTime() - lastAnniversary.getTime()) / (1000 * 60 * 60 * 24)
  );

  return `${years}년 ${remainingDays}일`;
}

interface ExtendedAppUser extends AppUser {
  join_date?: string;
  career_start_date?: string;
  work_status?: '근무중' | '휴무' | string;
}

type CompactTimeOption = {
  value: string;
  label: string;
};

function CompactTimeSelect({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: string;
  options: CompactTimeOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const selected = options.find(option => option.value === value);

  useEffect(() => {
    if (!open) return;

    const closeOutside = (event: MouseEvent | TouchEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    const closeEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };

    document.addEventListener('mousedown', closeOutside);
    document.addEventListener('touchstart', closeOutside);
    document.addEventListener('keydown', closeEscape);

    return () => {
      document.removeEventListener('mousedown', closeOutside);
      document.removeEventListener('touchstart', closeOutside);
      document.removeEventListener('keydown', closeEscape);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative min-w-0">
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(current => !current)}
        className="flex h-9 w-full min-w-0 items-center justify-between gap-1 rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-2.5 text-xs font-semibold tabular-nums text-[#1F2937] outline-none transition-colors hover:border-[#243B5A] focus:border-[#243B5A] focus:bg-white"
      >
        <span className="truncate">{selected?.label || value}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#64748B]" />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className="absolute left-0 top-[calc(100%+4px)] z-[80] max-h-48 w-full min-w-[76px] overflow-y-auto rounded-lg border border-[#E2E5E9] bg-white p-1 shadow-[0_8px_20px_rgba(15,23,42,0.16)]"
        >
          {options.map(option => (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected={option.value === value}
              onClick={() => {
                onChange(option.value);
                setOpen(false);
              }}
              className={`mb-0.5 flex w-full items-center justify-center rounded-md px-2 py-2 text-xs tabular-nums last:mb-0 ${
                option.value === value
                  ? 'bg-[#243B5A] font-bold text-white'
                  : 'text-[#1F2937] hover:bg-[#F5F6F8]'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function MainPage() {
  const appDialog = useAppDialog();
  const router = useRouter();
  const [currentUser, setCurrentUser] = useState<ExtendedAppUser | null>(null);
  const noticeBoardUser = useMemo(() => {
    if (!currentUser) return undefined;
    return { id: currentUser.id, name: currentUser.name, email: currentUser.email };
  }, [currentUser?.id, currentUser?.name, currentUser?.email]);
   const [mainTab, setMainTab] = useState<'NOTICE' | 'TASKS' | 'INVENTORY' | 'SHIP' | 'EDUCATION' | 'HR' | 'SHIP_LOCATION' | 'VEHICLE'>('NOTICE');
  const mainTabRef = useRef(mainTab);
  mainTabRef.current = mainTab;

  const [tasks, setTasks] = useState<Task[]>([]);
  const [loadingTasks, setLoadingTasks] = useState(false);
  const [showNoticeModal, setShowNoticeModal] = useState(false);
  const [myPendingTasks, setMyPendingTasks] = useState<Task[]>([]);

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
  const [educationRefreshVersion, setEducationRefreshVersion] = useState(0);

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
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [pushSettingsOpen, setPushSettingsOpen] = useState(false);
  const [pushSettingsEnabled, setPushSettingsEnabled] = useState(true);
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

  if (!pushNotificationTitle.trim() || !pushNotificationBody.trim()) {
    appDialog.alert('입력 확인', '알림 제목과 내용을 입력해 주세요.');
    return;
  }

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
    // 탭 전환/포커스가 잦아도 30초 안에는 다시 조회하지 않습니다. (공지 변경 알림은 force)
    if (!force && Date.now() - lastNoticeCheckRef.current < 30000) return;
    lastNoticeCheckRef.current = Date.now();
    try {
      const { data, error } = await supabase
        .from('notices')
        .select('id')
        .order('created_at', { ascending: false });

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
  const checkDormitoryMembership = useCallback(async (userId: string) => {
    if (!userId) return;
    try {
      const { data, error } = await supabase
        .from('dormitory_records')
        .select('id')
        .eq('user_id', userId)
        .maybeSingle();

      if (!error && data) {
        setIsDormitoryUser(true);
      } else {
        setIsDormitoryUser(false);
      }
    } catch (err) {
      console.error('기숙사 멤버십 확인 실패:', err);
      setIsDormitoryUser(false);
    }
  }, []);

  const fetchTasks = useCallback(async (user: AppUser) => {
    setLoadingTasks(true);
    try {
      const { data, error } = await supabase
        .from('tasks')
        .select('id, title, description, task_type, status, assigned_names, assigned_name, time_slot, start_date, created_at')
        .order('created_at', { ascending: false });
      if (error) throw error;
      
      const formattedTasks: Task[] = (data || []).map((t: any) => ({
        id: t.id,
        title: t.title,
        description: t.description,
        task_type: t.task_type,
        status: t.status,
        assigned_names: Array.isArray(t.assigned_names) 
          ? t.assigned_names 
          : (t.assigned_name ? [t.assigned_name] : ['홍길동']),
        time_slot: t.time_slot || '09:00~',
        start_date: t.start_date || new Date().toISOString().split('T')[0],
      }));

      setTasks(formattedTasks);

      const pending = formattedTasks.filter(t => t.assigned_names.includes(user.name) && t.status !== 'COMPLETED');
      if (pending.length > 0) {
        setMyPendingTasks(pending);
        setShowNoticeModal(true);
      }
    } catch (err: any) {
      console.error('업무 목록 불러오기 실패:', err);
    } finally {
      setLoadingTasks(false);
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

        let targetUser = localUser;
        const lookupKey = authUser?.id || localUser?.id;
        const lookupEmail = authUser?.email || localUser?.email;

        if (lookupKey || lookupEmail) {
          let query = supabase.from('app_users').select('*');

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
            await supabase.auth.signOut();
            localStorage.removeItem('currentUser');
            router.replace('/login');
            return;
          }

          if (appUserData) {
            targetUser = {
              id: appUserData.id,
              name: appUserData.name || appUserData.user_name || localUser?.name || '사용자',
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
        await checkDormitoryMembership(String(targetUser.id));
        await fetchTasks(targetUser);

      } catch (e) {
        console.error('세션 및 인증 초기화 실패:', e);
        localStorage.removeItem('currentUser');
        router.replace('/login');
      }
    };

    initAuthAndData();
  }, [router, checkUnreadNotices, loadLoginNotice, checkDormitoryMembership, fetchTasks]);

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
        if (document.hidden) return;
        setNavNewFlags(prev => ({ ...prev, NOTICE: true }));
        lastNoticeCheckRef.current = 0;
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
  }, [currentUser, checkUnreadNotices, fetchTasks, fetchInventory, fetchEducations]);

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

    const getNextLogoutTime = () => {
      const now = new Date();

      // 한국 시간 기준 현재 시각 계산
      const koreaNow = new Date(
        now.toLocaleString('en-US', { timeZone: 'Asia/Seoul' })
      );

      const logoutTime = new Date(koreaNow);
      logoutTime.setHours(6, 0, 0, 0);

      // 오늘 오전 6시가 이미 지났다면 다음 날 오전 6시
      if (koreaNow.getTime() >= logoutTime.getTime()) {
        logoutTime.setDate(logoutTime.getDate() + 1);
      }

      // 한국 시간과 실제 시스템 시각의 차이를 계산
      const offset = koreaNow.getTime() - now.getTime();

      return new Date(logoutTime.getTime() - offset);
    };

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

      const remaining = getNextLogoutTime().getTime() - Date.now();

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

  const handleOwnWorkStatusChange = async (status: '근무중' | '휴무') => {
    if (!currentUser) return;

    const currentStatus = currentUser.work_status === '휴무' ? '휴무' : '근무중';
    if (currentStatus === status) {
      setAccountMenuOpen(false);
      return;
    }

    try {
      let updateQuery = supabase
        .from('app_users')
        .update({ work_status: status })
        .eq('id', currentUser.id);

      const { data, error } = await updateQuery.select('id, work_status').maybeSingle();
      if (error) throw error;

      if (!data && currentUser.email) {
        const retry = await supabase
          .from('app_users')
          .update({ work_status: status })
          .eq('email', currentUser.email)
          .select('id, work_status')
          .maybeSingle();
        if (retry.error) throw retry.error;
        if (!retry.data) {
          throw new Error('업데이트된 구성원 행을 찾을 수 없습니다.');
        }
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
      appDialog.alert('근무 상태 저장 실패', `근무 상태를 저장하지 못했습니다.\n${error?.message || 'app_users 권한 및 work_status 컬럼을 확인해주세요.'}`);
    }
  };

  if (!currentUser) return null;

  const companyCareer = calculateCareerDetails(currentUser.join_date);
  const totalCareer = calculateCareerDetails(currentUser.career_start_date);

  // 관리자: 자주 쓰는 3개는 하단에 바로, 나머지는 '더보기'
  const adminMainItems = [
    { id: 'TASKS', label: '업무', icon: ListTodo },
    { id: 'INVENTORY', label: '자재', icon: Package },
    { id: 'VEHICLE', label: '차량', icon: CarFront },
  ];
  const adminMoreItems = [
    { id: 'NOTICE', label: '게시판', icon: Bell },
    { id: 'SHIP', label: '호선 현황', icon: Anchor },
    { id: 'EDUCATION', label: '교육 & EVENT', icon: GraduationCap },
    { id: 'HR', label: '인사 관리', icon: Users },
  ];
  const menuItems = [...adminMainItems, ...adminMoreItems];

  const employeeMenuItems = [
  { id: 'TASKS', label: '업무', icon: ListTodo },
  { id: 'VEHICLE', label: '차량', icon: CarFront },
  { id: 'SHIP_LOCATION', label: '호선 위치', icon: Ship },
  { id: 'EDUCATION', label: '교육·이벤트', icon: GraduationCap },
  //{ id: 'INVENTORY', label: '자재', icon: Package },
];

  const employeeBottomMenuItems = [
  { id: 'TASKS', label: '업무', icon: ListTodo },
  { id: 'VEHICLE', label: '차량', icon: CarFront },
  { id: 'SHIP_LOCATION', label: '호선 위치', icon: Ship },
  { id: 'EDUCATION', label: '교육·이벤트', icon: GraduationCap },
  //{ id: 'INVENTORY', label: '자재', icon: Package },
];

const desktopMenuItems = isAdmin
  ? menuItems
  : employeeMenuItems;

const bottomMenuItems = isAdmin
  ? adminMainItems
  : employeeBottomMenuItems;

  return (
    <div className="min-h-screen bg-[#F5F6F8] text-[#1F2937] flex flex-col pb-20 md:pb-0 font-sans relative">
      {appDialog.dialog}
      <header className="bg-white border-b border-[#E2E5E9] sticky top-0 z-30 shadow-2xs">
        <div className="max-w-full mx-auto px-2 sm:px-6 lg:px-8 h-14 flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            <div className="bg-[#243B5A] p-2 rounded-lg text-white shadow-xs">
              <Layers className="h-4 w-4 sm:h-5 sm:w-5" />
            </div>
            <div>
              <h1 className="text-sm sm:text-base font-bold text-[#1F2937] tracking-tight leading-none">
                통합현장관리 <span className="text-[#243B5A]">SYSTEM</span>
              </h1>
              <span className="text-[10px] text-[#64748B] hidden sm:inline-block">Enterprise Field Management</span>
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
{toastMessage && (
 <div className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-[9999] bg-[#243B5A] text-white px-6 py-5 rounded-2xl shadow-xl flex items-start gap-3 text-sm sm:text-base font-semibold border border-slate-600 min-w-[280px] max-w-[90vw]">
  <CheckCircle2 className="h-5 w-5 text-emerald-300 shrink-0 mt-0.5" />
  <span className="whitespace-normal break-words leading-relaxed min-w-0">
    {toastMessage}
  </span>
</div>
)}
            <div className="relative shrink-0">
              <button type="button" onClick={() => setAccountMenuOpen((open) => !open)} aria-expanded={accountMenuOpen} aria-haspopup="menu" className="flex items-center space-x-1.5 sm:space-x-2 bg-[#F5F6F8] px-2 sm:px-3 py-1.5 rounded-lg border border-[#E2E5E9] max-w-[170px] sm:max-w-none hover:bg-[#E9EDF2] transition">
                <ShieldCheck className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-[#243B5A] shrink-0" />
                <span className="text-xs font-semibold text-[#1F2937] truncate">{currentUser.name}</span>
                <span className={`text-[9px] sm:text-[10px] px-1.5 sm:px-2 py-0.5 rounded-full font-bold shrink-0 ${currentUser.work_status === '휴무' ? 'bg-blue-100 text-blue-700' : 'bg-emerald-100 text-emerald-700'}`}>{currentUser.work_status === '휴무' ? '휴무' : '근무중'}</span>
                <ChevronDown className={`h-3.5 w-3.5 text-[#64748B] transition-transform ${accountMenuOpen ? 'rotate-180' : ''}`} />
              </button>
              {accountMenuOpen && <>
                <button type="button" aria-label="계정 메뉴 닫기" className="fixed inset-0 z-[80] cursor-default" onClick={() => setAccountMenuOpen(false)} />
                <div role="menu" className="absolute right-0 top-[calc(100%+6px)] z-[90] w-52 rounded-xl border border-[#E2E5E9] bg-white p-1.5 shadow-[0_12px_32px_rgba(15,23,42,0.18)]">
                  <div className="px-3 pt-2 pb-1 text-[10px] font-bold text-[#64748B]">내 근무 상태 변경</div>
                  <div className="grid grid-cols-2 gap-1 px-1 pb-2">
                    <button type="button" role="menuitem" onClick={() => handleOwnWorkStatusChange('근무중')} className={`min-h-10 rounded-lg border px-2 py-2 text-[11px] font-bold ${currentUser.work_status !== '휴무' ? 'border-emerald-300 bg-emerald-50 text-emerald-700' : 'border-[#E2E5E9] bg-white text-[#64748B]'}`}>● 근무중</button>
                    <button type="button" role="menuitem" onClick={() => handleOwnWorkStatusChange('휴무')} className={`min-h-10 rounded-lg border px-2 py-2 text-[11px] font-bold ${currentUser.work_status === '휴무' ? 'border-blue-300 bg-blue-50 text-blue-700' : 'border-[#E2E5E9] bg-white text-[#64748B]'}`}>● 휴무</button>
                  </div>
                  <div className="border-t border-[#E2E5E9] px-1 py-2">
  <PushNotificationButton />
</div>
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
        <aside className="hidden md:block w-56 bg-white border-r border-[#E2E5E9] p-3 space-y-1 shrink-0">
          <div className="px-3 py-2 text-[10px] font-bold text-[#64748B] uppercase tracking-wider">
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
                  {navNewFlags[item.id] && <span className="text-[9px] font-black text-red-600 leading-none">N</span>}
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
              key={`education-${educationRefreshVersion}`}
              isAdmin={isAdmin}
              educations={educations}
              eduRecords={eduRecords}
              loadingEdu={loadingEdu}
              fetchEducations={fetchEducations}
              fetchEducationRecords={fetchEducationRecords}
              currentUser={{ name: currentUser.name }}
            />
          )}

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

      <nav className="md:hidden fixed bottom-0 left-0 right-0 bg-white border-t border-[#E2E5E9] z-40 px-1 py-1.5 flex justify-between items-center shadow-lg">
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
              <span className="text-[10px] sm:text-[11px] leading-tight tracking-tight truncate w-full text-center">
                <span className="flex items-center justify-center gap-1">
                  <span>{item.label}</span>
                  {navNewFlags[item.id] && <span className="text-[8px] font-black text-red-600 leading-none">N</span>}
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
            <span className="flex items-center gap-1 text-[10px] sm:text-[11px] leading-tight">
              더보기
              {adminMoreItems.some(item => navNewFlags[item.id]) && <span className="text-[8px] font-black text-red-600">N</span>}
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
                  {navNewFlags[item.id] && <span className="text-[9px] font-black text-red-600">N</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {showExitModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl max-w-sm w-full p-5 shadow-xl border border-[#E2E5E9] space-y-4">
            <div className="flex items-center space-x-3">
              <div className="p-2.5 bg-[#243B5A]/10 rounded-xl text-[#243B5A]">
                <AlertCircle className="h-6 w-6" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-[#1F2937]">시스템 종료</h3>
                <p className="text-xs text-[#64748B]">시스템을 종료하고 로그아웃 하시겠습니까?</p>
              </div>
            </div>

            <div className="flex space-x-2 pt-2">
              <button
                type="button"
                onClick={cancelExitApp}
                className="flex-1 py-2.5 px-4 bg-[#F5F6F8] text-[#1F2937] hover:bg-[#E2E5E9] text-xs font-semibold rounded-lg transition border border-[#E2E5E9] cursor-pointer"
              >
                취소
              </button>
              <button
                type="button"
                onClick={confirmExitApp}
                className="flex-1 py-2.5 px-4 bg-[#243B5A] text-white hover:bg-[#1a2d46] text-xs font-bold rounded-lg transition shadow-xs cursor-pointer"
              >
                확인
              </button>
            </div>
          </div>
        </div>
      )}
      {showLoginNotice && !isAdmin && loginNotice && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-900/40 p-4">
          <div role="dialog" aria-modal="true" aria-label="중요 공지 알림" className="relative flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-[#E2E5E9] bg-white text-[#1F2937] shadow-xl">
            <div className="flex shrink-0 items-center justify-between border-b border-[#E2E5E9] p-4 sm:p-5">
              <span className="inline-flex items-center gap-1 rounded-md bg-[#243B5A] px-2 py-1 text-[10px] font-bold text-white">
                <Bell className="h-3 w-3" />
                중요 공지 알림
              </span>
              <button type="button" onClick={() => closeLoginNotice(false)} className="cursor-pointer p-1 text-[#64748B] hover:text-[#1F2937]" aria-label="닫기">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex-1 space-y-3 overflow-y-auto p-4 sm:p-5">
              <h2 className="text-sm font-bold sm:text-base">{String(loginNotice.title ?? '')}</h2>
              <div className="flex items-center gap-3 border-b border-[#E2E5E9] pb-2 text-[10px] text-[#64748B]">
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
        </div>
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
          <p className="text-xs text-[#64748B]">직원 일일업무 자동 발송 설정</p>
        </div>
      </div>

      <div className="rounded-lg border border-[#E2E5E9] p-3 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-[#1F2937]">자동 발송</span>
          <span className="text-xs text-[#64748B]">기본 사용</span>
        </div>

        <label className="flex items-center justify-between cursor-pointer">
          <span className="text-xs text-[#475569]">매일 업무 알림 발송</span>
          <input
  type="checkbox"
  checked={pushSettingsEnabled}
  onChange={(e) => setPushSettingsEnabled(e.target.checked)}
  disabled={pushSettingsLoading || pushSettingsSaving}
  className="h-4 w-4 accent-[#243B5A]"
/>
        </label>

      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
  <CompactTimeSelect
    ariaLabel="발송 시간 시"
    value={pushSettingsHour}
    options={Array.from({ length: 24 }, (_, hour) =>
      String(hour).padStart(2, '0')
    ).map(hour => ({ value: hour, label: `${hour}시` }))}
    onChange={setPushSettingsHour}
  />

  <span className="text-sm font-bold text-[#64748B]">:</span>

  <CompactTimeSelect
    ariaLabel="발송 시간 분"
    value={pushSettingsMinute}
    options={Array.from({ length: 60 }, (_, minute) =>
      String(minute).padStart(2, '0')
    ).map(minute => ({ value: minute, label: `${minute}분` }))}
    onChange={setPushSettingsMinute}
  />
</div>
        </div>
                <div className="border-t border-[#E2E5E9] pt-3 space-y-3">
          <div>
            <label className="block text-xs font-bold text-[#1F2937] mb-2">
              알림 제목
            </label>
            <input
              type="text"
              value={pushNotificationTitle}
              onChange={(e) => setPushNotificationTitle(e.target.value)}
              maxLength={100}
              disabled={pushSettingsLoading || pushSettingsSaving}
              placeholder="알림 제목을 입력하세요"
              className="h-9 w-full rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-3 text-xs text-[#1F2937] outline-none focus:border-[#243B5A] disabled:opacity-50"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-[#1F2937] mb-2">
              알림 내용
            </label>
            <textarea
              value={pushNotificationBody}
              onChange={(e) => setPushNotificationBody(e.target.value)}
              maxLength={300}
              rows={3}
              disabled={pushSettingsLoading || pushSettingsSaving}
              placeholder="직원에게 전달할 알림 내용을 입력하세요"
              className="w-full resize-none rounded-lg border border-[#E2E5E9] bg-[#F5F6F8] px-3 py-2 text-xs text-[#1F2937] outline-none focus:border-[#243B5A] disabled:opacity-50"
            />
            <p className="mt-1 text-right text-[10px] text-[#94A3B8]">
              {pushNotificationBody.length}/300자
            </p>
          </div>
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
