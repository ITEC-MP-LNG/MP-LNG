'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { saveMyNightTask, saveMyTaskRemarks, saveMyTaskStatus } from '@/lib/tasksApi';
import { EMPTY_TRANSFER_DRAFT, hasTransferTarget, RemarkTransferPicker, saveRemarkTransfer } from '@/components/RemarkTransfer';
import type { TransferDraft } from '@/components/RemarkTransfer';
import CabinWorkEmployee, { type CabinCard } from '@/components/CabinWorkEmployee';
import { cabinShipKey } from '@/lib/cabin';
import { cabinOf, jobsOf, loadMyMonth, resolveDay, SCHEDULE_ENABLED, type MyMonth } from '@/lib/workSchedule';
import { addBlock, BLOCK_REASONS, blockReasonOf, joinBlock, mergeRemarks, splitBlock } from '@/lib/taskReport';

 type TaskStatus = 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';
 type TaskType = 'DAILY' | 'DAILY_OTHER';

 interface EmployeeTask {
  id: string;
  title: string;
  description?: string | null;
  start_date: string;
  end_date?: string | null;
  time_slot?: string | null;
  assigned_names: string[];
  day_workers: string[];
  night_workers: string[];
  evening_workers?: string[];
  shift_type?: string | null;
  status: TaskStatus;
  task_type: TaskType | string;
  created_by_id?: string | null;
  created_by_name?: string | null;
  category?: string | null;
  cargo_hold?: string | null;
  remarks?: string | null;
  remarks_edited_at?: string | null;
  photo_paths?: string[] | null;
  completion_pending_review?: boolean;
}

interface EmployeeUser {
  id: string;
  name: string;
  role: string;
}

interface EmployeeContact {
  name: string;
  phone?: string | null;
}

interface WorkManagementEmployeeProps {
  currentUser?: EmployeeUser | null;
  // 로그인 공지 팝업이 닫힌 뒤(true)에 안전확인서를 표시합니다. 미지정 시 즉시 허용합니다.
  safetyGateReady?: boolean;
}

const NAVY = '#243B5A';
const BORDER = '#E2E5E9';
const MUTED = '#64748B';

const formatDate = (date: Date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const getTomorrow = () => {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  return formatDate(date);
};

const shiftDate = (base: string, days: number) => {
  const date = new Date(`${base}T00:00:00`);
  date.setDate(date.getDate() + days);
  return formatDate(date);
};

// 직원 화면은 오늘/내일 업무와 최근 N일 지난 업무만 보여주므로 그 범위만 조회합니다.
const PAST_TASK_DAYS = 3;
const TASK_COLUMNS = 'id, title, description, start_date, end_date, time_slot, assigned_names, day_workers, night_workers, evening_workers, shift_type, status, task_type, created_by_id, created_by_name, category, cargo_hold, remarks, remarks_edited_at, photo_paths, completion_pending_review';

// 다른 메뉴에 갔다가 돌아올 때 3분 안에는 받아둔 업무를 다시 사용합니다.
// 메모리에만 두므로 앱을 새로 열면 항상 새로 조회하고, 저장을 시작하면 바로 무효화합니다.
const TASK_CACHE_MS = 3 * 60 * 1000;
const taskCache: { key: string; at: number; tasks: EmployeeTask[] } = { key: '', at: 0, tasks: [] };

const normalizeTaskDate = (value?: string | null) => String(value || '').slice(0, 10);

const normalizeNames = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.map(String).map(name => name.trim()).filter(Boolean);
  if (typeof value === 'string') return value.split(',').map(name => name.trim()).filter(Boolean);
  return [];
};

const statusText: Record<TaskStatus, string> = {
  PENDING: '대기',
  IN_PROGRESS: '진행중',
  COMPLETED: '완료',
};

export default function WorkManagementEmployee({ currentUser, safetyGateReady = true }: WorkManagementEmployeeProps) {
  const [tasks, setTasks] = useState<EmployeeTask[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [taskView, setTaskView] = useState<'MINE' | 'ALL' | 'PAST'>('MINE');
  const [employeeContacts, setEmployeeContacts] = useState<EmployeeContact[]>([]);
  const [phoneConfirm, setPhoneConfirm] = useState<{ name: string; phone: string } | null>(null);
  const [loadError, setLoadError] = useState('');

  // 안전 안내는 직원이 '내 업무'를 직접 선택할 때 표시합니다.
  // 오늘 숨기기 설정은 사용자·날짜별 브라우저 저장소에만 보관하며 DB는 변경하지 않습니다.
  const [safetyConfirmed, setSafetyConfirmed] = useState(true);
  // 탭을 오가며 화면이 다시 만들어져도 같은 날 같은 접속에서는 안전확인서를 다시 띄우지 않도록 sessionStorage로 기억합니다.
  const [safetyPromptShown, setSafetyPromptShown] = useState(() => {
    try {
      if (typeof window === 'undefined') return false;
      const d = new Date();
      const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      return window.sessionStorage.getItem(`work-safety-prompted:${currentUser?.id || String(currentUser?.name || '').trim().toLowerCase()}:${day}`) === '1';
    } catch {
      return false;
    }
  });
  const [hideSafetyToday, setHideSafetyToday] = useState(false);
  const [selectedTask, setSelectedTask] = useState<EmployeeTask | null>(null);
  // 사진은 '사진 보기'를 눌렀을 때만 화면에 불러옵니다. (경로만 목록과 함께 받고 이미지 요청은 그때 발생)
  const [photoViewerTask, setPhotoViewerTask] = useState<EmployeeTask | null>(null);
  // 비고 작성 (상태는 그대로 둡니다)
  const [statusModal, setStatusModal] = useState<{ task: EmployeeTask; remarks: string } | null>(null);
  const [blockSheet, setBlockSheet] = useState<{ task: EmployeeTask; reason: string; detail: string } | null>(null);
  const [nightEditor, setNightEditor] = useState<{
    task: EmployeeTask | null;
    title: string;
    description: string;
    date: string;
  } | null>(null);
  const [remarkEditor, setRemarkEditor] = useState<{ task: EmployeeTask; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');

  const today = useMemo(() => formatDate(new Date()), []);
  const tomorrow = useMemo(() => getTomorrow(), []);
  const userName = String(currentUser?.name || '').trim();
  const normalizedUserName = userName.toLowerCase();
  const safetyHideKey = `work-safety-hidden:${currentUser?.id || normalizedUserName}:${today}`;

  // 비고를 다음 업무로 전달: 저장에 성공한 뒤에만 호출합니다. 업무(칩)를 고르지 않았으면 비고에만 남습니다.
  const transferDraftRef = useRef<TransferDraft>(EMPTY_TRANSFER_DRAFT);
  const flushTransfer = async (task: EmployeeTask, remarks: string) => {
    const draft = transferDraftRef.current;
    transferDraftRef.current = EMPTY_TRANSFER_DRAFT;
    const result = await saveRemarkTransfer(
      draft,
      remarks,
      { id: task.id, title: task.title, category: task.category, cargo_hold: task.cargo_hold },
      { id: currentUser?.id, name: userName },
    );
    if (result.error) setNotice(`비고는 저장되었지만 다음 업무로 전달하지 못했습니다: ${result.error}`);
    else if (result.count > 0) setNotice(prev => `${prev ? `${prev} ` : ''}다음 업무로 ${result.count}건 전달했습니다.`);
  };

  const handleMineViewClick = () => {
    setTaskView('MINE');
    showSafetyPromptOnce();
  };

  const showSafetyPromptOnce = () => {
    if (safetyPromptShown) return;
    try {
      window.sessionStorage.setItem(`work-safety-prompted:${currentUser?.id || normalizedUserName}:${today}`, '1');
    } catch {
      // 무시
    }

    let hiddenToday = false;
    try {
      hiddenToday = window.localStorage.getItem(safetyHideKey) === '1';
    } catch {
      // 브라우저 저장소를 사용할 수 없어도 안전 안내 자체는 정상 표시합니다.
    }
    setSafetyPromptShown(true);
    if (hiddenToday) {
      setSafetyConfirmed(true);
      return;
    }

    setHideSafetyToday(false);
    setSafetyConfirmed(false);
  };

  // 시작 화면이 '내 업무'이므로, 공지 팝업이 끝나면 바로 안전확인서를 표시합니다. (DB 호출 없음)
  useEffect(() => {
    if (!safetyGateReady || safetyPromptShown || !userName) return;
    showSafetyPromptOnce();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [safetyGateReady, safetyPromptShown, userName]);

  const confirmSafety = () => {
    if (hideSafetyToday) {
      try {
        window.localStorage.setItem(safetyHideKey, '1');
      } catch {
        // 저장소 사용이 제한된 경우 이번 화면에서만 확인 상태를 유지합니다.
      }
    }
    setSafetyConfirmed(true);
  };

  const fetchTasks = useCallback(async () => {
    if (!currentUser?.id || !userName) {
      setTasks([]);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setLoadError('');
    try {
      // QR/GPS 및 관리자 전용 필드는 조회하지 않습니다.
      // 전체 업무가 아니라 [오늘-3일 ~ 내일] 범위의 일일/야간업무만 조회합니다 (호출 크기 최소화).
      const { data, error } = await supabase
        .from('tasks')
        .select(TASK_COLUMNS)
        // 끝나는 날을 기준으로 받아, 며칠 전에 시작해 오늘까지 이어지는 CABIN 업무도 함께 받습니다. (일일업무는 시작일과 종료일이 같음)
        .in('task_type', ['DAILY', 'DAILY_OTHER', 'CABIN'])
        .gte('end_date', shiftDate(today, -PAST_TASK_DAYS))
        .lte('start_date', tomorrow)
        .order('start_date', { ascending: true });
      if (error) throw error;

      const formatted: EmployeeTask[] = (data || []).map((row: any) => ({
        ...row,
        status: (row.status || 'PENDING') as TaskStatus,
        assigned_names: normalizeNames(row.assigned_names),
        day_workers: normalizeNames(row.day_workers),
        night_workers: normalizeNames(row.night_workers),
        evening_workers: normalizeNames(row.evening_workers),
        completion_pending_review: row.completion_pending_review === true,
        photo_paths: Array.isArray(row.photo_paths) ? row.photo_paths : [],
      }));

      // 범위 내 업무를 한 번만 받아두고, 내 업무/전체 업무/지난 업무는 화면에서 필터링합니다.
      // 주간 업무 등은 아래 화면 필터에서 제외하며, 야간 자율업무는 작성자 본인에게만 표시합니다.
      setTasks(formatted);
      taskCache.key = `${currentUser.id}:${today}`;
      taskCache.at = Date.now();
      taskCache.tasks = formatted;
    } catch (error: any) {
      setLoadError(error?.message || '업무를 불러오지 못했습니다.');
    } finally {
      setIsLoading(false);
    }
  }, [currentUser?.id, userName, normalizedUserName, today, tomorrow]);

  useEffect(() => {
    if (currentUser?.id && taskCache.key === `${currentUser.id}:${today}` && Date.now() - taskCache.at < TASK_CACHE_MS) {
      setTasks(taskCache.tasks);
      setIsLoading(false);
      return;
    }
    void fetchTasks();
  }, [fetchTasks, currentUser?.id, today]);

  useEffect(() => {
    if (saving) taskCache.at = 0;
  }, [saving]);

  // 전화번호는 '전화 연결'을 처음 누를 때 한 번만 조회합니다 (화면 진입 시 호출 없음).
  const loadEmployeeContacts = async (): Promise<EmployeeContact[]> => {
    if (employeeContacts.length > 0) return employeeContacts;
    const { data, error } = await supabase.from('app_users').select('name, phone');
    if (error || !data) return [];
    const contacts = data.map((row: any) => ({ name: String(row.name || '').trim(), phone: row.phone || null }));
    setEmployeeContacts(contacts);
    return contacts;
  };

  const isAssignedToCurrentUser = useCallback((task: EmployeeTask) => [
    ...task.assigned_names,
    ...task.day_workers,
    ...task.night_workers,
    ...(task.evening_workers || []),
  ].some(name => name.trim().toLowerCase() === normalizedUserName), [normalizedUserName]);

  const isOwnNightTask = useCallback((task: EmployeeTask) => {
    const isCreator = task.created_by_id && currentUser?.id
      ? task.created_by_id === currentUser.id
      : String(task.created_by_name || '').trim().toLowerCase() === normalizedUserName;
    return Boolean(isCreator);
  }, [currentUser?.id, normalizedUserName]);

  const visibleTasks = useMemo(() => tasks.filter(task => {
    if (task.task_type === 'DAILY_OTHER') return isOwnNightTask(task);
    if (task.task_type !== 'DAILY') return false;
    return taskView === 'ALL' || isAssignedToCurrentUser(task);
  }), [tasks, taskView, isAssignedToCurrentUser, isOwnNightTask]);

  const todayTasks = useMemo(() => visibleTasks.filter(task =>
    task.task_type === 'DAILY' && normalizeTaskDate(task.start_date) === today &&
    task.status !== 'COMPLETED'
  ), [visibleTasks, today]);

  const tomorrowTasks = useMemo(() => visibleTasks.filter(task =>
    task.task_type === 'DAILY' && normalizeTaskDate(task.start_date) === tomorrow &&
    task.status !== 'COMPLETED'
  ), [visibleTasks, tomorrow]);

  // 완료를 누르지 않고 지나간 내 업무와, 오늘 완료해서 아직 되돌릴 수 있는 내 업무
  const missedTasks = useMemo(() => tasks.filter(task =>
    task.task_type === 'DAILY' && normalizeTaskDate(task.start_date) < today && task.status !== 'COMPLETED' && isAssignedToCurrentUser(task)
  ), [tasks, today, isAssignedToCurrentUser]);
  const doneTodayTasks = useMemo(() => tasks.filter(task =>
    task.task_type === 'DAILY' && normalizeTaskDate(task.start_date) === today && task.status === 'COMPLETED' && isAssignedToCurrentUser(task)
  ), [tasks, today, isAssignedToCurrentUser]);

  // ── CABIN 근무 ── 등록된 CABIN 업무와 (근무표를 쓰면) 내 근무표의 CABIN 근무를 보여줍니다.
  const [myMonths, setMyMonths] = useState<MyMonth[]>([]);
  useEffect(() => {
    if (!SCHEDULE_ENABLED || !currentUser?.id) return;
    let alive = true;
    const months = Array.from(new Set([today, shiftDate(today, -1)].map(date => date.slice(0, 7))));
    Promise.all(months.map(month => loadMyMonth(String(currentUser.id), month).catch(() => null)))
      .then(result => { if (alive) setMyMonths(result.filter((item): item is MyMonth => !!item)); });
    return () => { alive = false; };
  }, [currentUser?.id, today]);
  const cabinCards = useMemo<CabinCard[]>(() => {
    const has = (names?: string[]) => (names || []).some(name => name.trim().toLowerCase() === normalizedUserName);
    // 자정을 넘긴 야간 근무자는 오전 9시까지 어제 근무도 봅니다.
    const dates = new Date().getHours() < 9 ? [shiftDate(today, -1), today] : [today];
    return dates.flatMap(date => {
      const cards: CabinCard[] = tasks.filter(task => task.task_type === 'CABIN' && task.status !== 'COMPLETED'
        && normalizeTaskDate(task.start_date) <= date && normalizeTaskDate(task.end_date || task.start_date) >= date).flatMap(task => {
        const three = task.shift_type === '3교대';
        const crew = [
          { label: three ? 'Day' : '주간', names: task.day_workers },
          { label: 'Evening', names: three ? task.evening_workers || [] : [] },
          { label: three ? 'Night' : '야간', names: task.night_workers },
        ];
        const shift = crew.find(group => has(group.names))?.label || '';
        if (taskView !== 'ALL' && !shift) return [];
        if (date !== today && shift !== '야간' && shift !== 'Night') return [];
        return [{ key: `${task.id}-${date}`, date, shipKey: cabinShipKey(task.category), ship: task.category || '호선 미지정', tank: task.cargo_hold || '', jobs: [task.title], description: task.description || '', shift, crew, taskId: task.id }];
      });
      const month = myMonths.find(item => item.month === date.slice(0, 7));
      const day = Number(date.slice(8));
      const { code, base } = resolveDay(month?.row?.days[String(day)], month?.leaves.find(item => item.date === date), month?.off.includes(date));
      const cabin = cabinOf(code) || (code.endsWith('반차') ? cabinOf(base) : null);
      if (month && cabin && (date === today || cabin.shift === '야간' || cabin.shift === 'Night') && !cards.some(card => card.shift && card.shipKey === cabin.ship)) {
        cards.unshift({ key: `roster-${date}`, date, shipKey: cabin.ship, ship: cabin.ship, tank: '', jobs: jobsOf(month.chart, cabin.ship, day).map(job => `${job.tank} ${job.text}`.trim()), shift: cabin.shift, crew: [] });
      }
      return cards;
    });
  }, [tasks, myMonths, today, taskView, normalizedUserName]);

  const nightTasks = useMemo(() => visibleTasks.filter(task =>
    task.task_type === 'DAILY_OTHER' && task.start_date === today && task.status !== 'COMPLETED'
  ), [visibleTasks, today]);

  const groupedToday = useMemo(() => ({
    morning: todayTasks.filter(task => String(task.time_slot || '').includes('오전')),
    afternoon: todayTasks.filter(task => String(task.time_slot || '').includes('오후')),
    allDay: todayTasks.filter(task => String(task.time_slot || '').includes('종일')),
    other: todayTasks.filter(task => !['오전', '오후', '종일'].some(slot => String(task.time_slot || '').includes(slot))),
  }), [todayTasks]);

  // 지난 업무: 완료된 내 업무(내가 작성한 야간업무 포함), 오늘 포함 3일 전까지
  const pastTasks = useMemo(() => {
    const cutoff = shiftDate(today, -PAST_TASK_DAYS);
    return tasks
      .filter(task => {
        if (task.status !== 'COMPLETED') return false;
        const date = normalizeTaskDate(task.start_date);
        if (date < cutoff || date > today) return false;
        if (task.task_type === 'DAILY_OTHER') return isOwnNightTask(task);
        return task.task_type === 'DAILY' && isAssignedToCurrentUser(task);
      })
      .sort((a, b) => String(b.start_date).localeCompare(String(a.start_date)));
  }, [tasks, today, isOwnNightTask, isAssignedToCurrentUser]);

  const saveRemark = async () => {
    if (!remarkEditor) return;
    const { task, text } = remarkEditor;
    if (!pastTasks.some(item => item.id === task.id)) {
      setNotice('최근 3일 이내의 본인 업무만 비고를 수정할 수 있습니다.');
      setRemarkEditor(null);
      return;
    }
    if ((task.remarks || '') === text) {
      // 내용은 그대로 두고 '전달'만 체크한 경우에도 전달은 저장합니다.
      const draft = transferDraftRef.current;
      if (hasTransferTarget(draft) && text.trim()) {
        void flushTransfer(task, text);
        setRemarkEditor(null);
        return;
      }
      setRemarkEditor(null);
      return;
    }
    setSaving(true);
    try {
      const { data: latest, error: readError } = await supabase.from('tasks').select('remarks').eq('id', task.id).maybeSingle();
      if (readError) throw readError;
      const merged = mergeRemarks(task.remarks || '', String(latest?.remarks || ''), text);
      const { data, error } = await saveMyTaskRemarks(task.id, merged);
      if (error) throw error;
      if (!data) throw new Error('업무를 찾을 수 없거나 상태가 변경되었습니다. 새로고침 후 다시 시도해 주세요.');
      setTasks(prev => prev.map(item => item.id === task.id ? { ...item, remarks: merged, remarks_edited_at: data.remarks_edited_at } : item));
      setRemarkEditor(null);
      setNotice(merged === text ? '비고가 수정되었습니다.' : '동료가 적은 비고와 합쳐 저장했습니다.');
      void flushTransfer(task, merged);
    } catch (error: any) {
      setNotice(`비고 저장 실패: ${error?.message || '알 수 없는 오류'}`);
    } finally {
      setSaving(false);
    }
  };

  const canEditNightTask = useCallback((task: EmployeeTask) => {
    if (task.task_type !== 'DAILY_OTHER') return false;
    if (task.created_by_id && currentUser?.id) return task.created_by_id === currentUser.id;
    return String(task.created_by_name || '').trim().toLowerCase() === normalizedUserName;
  }, [currentUser?.id, normalizedUserName]);

  // 상태 저장. 누르기 직전에 그 업무 한 건만 다시 읽어, 동료가 먼저 적은 비고나 완료를 덮어쓰지 않습니다.
  const saveReport = async (task: EmployeeTask, status: TaskStatus | null, nextRemarks: (latest: string) => string, doneMessage: string, notifyBlocked = false) => {
    if (saving || !currentUser?.id) return false;
    if (task.task_type === 'DAILY' && !isAssignedToCurrentUser(task)) {
      setNotice('배정된 직원만 처리할 수 있습니다.');
      return false;
    }
    setSaving(true);
    try {
      const { data: latest, error: readError } = await supabase.from('tasks').select('status, remarks, completion_pending_review').eq('id', task.id).maybeSingle();
      if (readError) throw readError;
      if (!latest) {
        setTasks(prev => prev.filter(item => item.id !== task.id));
        throw new Error('삭제된 업무입니다.');
      }
      const latestPatch: Partial<EmployeeTask> = { status: (latest.status || 'PENDING') as TaskStatus, remarks: latest.remarks, completion_pending_review: latest.completion_pending_review === true };
      // 내가 볼 때와 완료 여부가 달라졌으면 저장하지 않고 최신 상태를 보여줍니다.
      if ((latestPatch.status === 'COMPLETED') !== (task.status === 'COMPLETED')) {
        setTasks(prev => prev.map(item => item.id === task.id ? { ...item, ...latestPatch } : item));
        setNotice(latestPatch.status === 'COMPLETED' ? '다른 작업자가 먼저 완료했습니다.' : '그 사이 업무 상태가 바뀌었습니다. 다시 확인해 주세요.');
        return true;
      }
      const nextStatus = status || latestPatch.status!;
      const remarks = nextRemarks(String(latest.remarks || ''));
      // 주간 불러오기로 만든 일일업무면 서버가 같은 주간업무 상태도 함께 맞춥니다.
      const { error } = await saveMyTaskStatus(task.id, nextStatus, remarks, notifyBlocked);
      if (error) throw error;
      const patch: Partial<EmployeeTask> = { status: nextStatus, remarks, ...(task.task_type === 'DAILY' ? { completion_pending_review: nextStatus === 'COMPLETED' } : {}) };
      setTasks(prev => prev.map(item => item.id === task.id ? { ...item, ...patch } : item));
      setNotice(doneMessage);
      if (!status) void flushTransfer(task, splitBlock(remarks).rest); // 비고 창에서 '다음 업무로 전달'을 고른 경우만
      setSelectedTask(null);
      return true;
    } catch (error: any) {
      setNotice(`저장 실패: ${error?.message || '알 수 없는 오류'}`);
      return false;
    } finally {
      setSaving(false);
    }
  };
  const completeTask = (task: EmployeeTask) => void saveReport(task, 'COMPLETED', latest => latest, `'${task.title}' 완료했습니다.${task.task_type === 'DAILY' ? " 잘못 눌렀으면 아래 '오늘 완료한 업무'에서 취소할 수 있습니다." : ''}`);
  const undoComplete = (task: EmployeeTask) => void saveReport(task, 'PENDING', latest => splitBlock(latest).rest, `'${task.title}' 완료를 취소했습니다.`);
  const clearBlock = (task: EmployeeTask) => void saveReport(task, 'PENDING', latest => splitBlock(latest).rest, `'${task.title}' 진행 안 됨을 취소했습니다.`);
  const saveBlock = async () => {
    if (!blockSheet?.reason) return;
    const { task, reason, detail } = blockSheet;
    if (await saveReport(task, 'PENDING', latest => addBlock(latest, reason, detail, userName), `'${task.title}' 진행 안 됨을 관리자에게 알렸습니다.`, true)) setBlockSheet(null);
  };
  const saveRemarkOnly = async () => {
    if (!statusModal) return;
    const { task, remarks } = statusModal;
    if (await saveReport(task, null, latest => joinBlock(splitBlock(latest).line, mergeRemarks(splitBlock(task.remarks).rest, splitBlock(latest).rest, remarks)), '비고를 저장했습니다.')) setStatusModal(null);
  };
  const canReport = (task: EmployeeTask) => normalizeTaskDate(task.start_date) <= today && task.status !== 'COMPLETED'
    && (task.task_type === 'DAILY_OTHER' ? isOwnNightTask(task) : isAssignedToCurrentUser(task));
  const renderReportButtons = (task: EmployeeTask) => canReport(task) && (
    <div className="mt-2.5 flex gap-2" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <button type="button" disabled={saving} onClick={() => completeTask(task)} className="min-h-12 flex-[3] rounded-lg bg-emerald-700 text-sm font-bold text-white disabled:opacity-50">완료</button>
      {task.task_type === 'DAILY' && (blockReasonOf(task)
        ? <button type="button" disabled={saving} onClick={() => clearBlock(task)} className="min-h-12 flex-[2] rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-600 disabled:opacity-50">안 됨 취소</button>
        : <button type="button" disabled={saving} onClick={() => setBlockSheet({ task, reason: '', detail: '' })} className="min-h-12 flex-[2] rounded-lg border border-rose-300 bg-white text-xs font-bold text-rose-700 disabled:opacity-50">진행 안 됨</button>)}
    </div>
  );

  const saveNightTask = async () => {
    if (!nightEditor || !currentUser?.id || !userName || !nightEditor.title.trim()) return;
    setSaving(true);
    try {
      const payload = {
        title: nightEditor.title.trim(),
        description: nightEditor.description.trim(),
        date: nightEditor.date,
      };

      if (nightEditor.task) {
        if (!canEditNightTask(nightEditor.task)) throw new Error('작성자 본인의 야간업무만 수정할 수 있습니다.');
        const editedId = nightEditor.task.id;
        const { error } = await saveMyNightTask({ id: editedId, ...payload });
        if (error) throw error;
        setTasks(prev => prev.map(item => item.id === editedId ? {
          ...item,
          title: payload.title,
          description: payload.description,
          start_date: payload.date,
          end_date: payload.date,
          assigned_names: [userName],
        } : item));
      } else {
        const { data, error } = await saveMyNightTask(payload);
        if (error) throw error;
        if (data) {
          const row: any = data;
          setTasks(prev => [...prev, {
            ...row,
            status: (row.status || 'PENDING') as TaskStatus,
            assigned_names: normalizeNames(row.assigned_names),
            day_workers: normalizeNames(row.day_workers),
            night_workers: normalizeNames(row.night_workers),
            evening_workers: normalizeNames(row.evening_workers),
            completion_pending_review: row.completion_pending_review === true,
          }]);
        }
      }
      setNightEditor(null);
      setNotice('야간업무가 저장되었습니다.');
    } catch (error: any) {
      setNotice(`야간업무 저장 실패: ${error?.message || '알 수 없는 오류'}`);
    } finally {
      setSaving(false);
    }
  };

  const getTaskWorkers = (task: EmployeeTask) => Array.from(new Set([
    ...task.assigned_names,
    ...task.day_workers,
    ...(task.evening_workers || []),
    ...task.night_workers,
  ].map(name => name.trim()).filter(Boolean)));

  const handleCallWorker = async (workerName: string) => {
    const contacts = await loadEmployeeContacts();
    const worker = contacts.find(contact =>
      contact.name.trim().toLowerCase() === workerName.trim().toLowerCase()
    );
    const phone = worker?.phone?.trim();
    if (!phone) {
      setNotice(`${workerName}님의 전화번호가 등록되어 있지 않습니다.`);
      return;
    }
    setPhoneConfirm({ name: workerName, phone: phone.replace(/[^0-9+]/g, '') });
  };

  const renderTask = (task: EmployeeTask, isNight = false) => (
    <div
      key={task.id}
      role="button"
      tabIndex={0}
      onClick={() => setSelectedTask(task)}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedTask(task); } }}
      className="w-full rounded-xl border bg-white p-2.5 text-left shadow-sm transition-colors hover:bg-slate-50"
      style={{ borderColor: BORDER }}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex flex-wrap items-center gap-1.5">
            {task.category && <span className="rounded-md bg-[#EEF2F7] px-2 py-0.5 text-2xs font-bold text-[#243B5A]">{task.category}</span>}
            {task.cargo_hold && <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-2xs font-semibold text-indigo-700">{task.cargo_hold}</span>}
            {task.time_slot && <span className="rounded-md bg-slate-100 px-2 py-0.5 text-2xs font-semibold text-slate-600">{isNight ? '야간' : task.time_slot}</span>}
            {task.completion_pending_review && <span className="rounded-md bg-amber-50 px-2 py-0.5 text-2xs font-semibold text-amber-700">관리자 확인 대기</span>}
            {(task.photo_paths || []).length > 0 && <span className="rounded-md bg-blue-50 px-2 py-0.5 text-2xs font-semibold text-blue-700">사진 {(task.photo_paths || []).length}</span>}
          </div>
          <p className="break-words text-sm font-bold text-slate-800">{task.title}</p>
          {task.description && <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-xs text-slate-500">{task.description}</p>}
          {taskView === 'ALL' && !isNight && (
            <div className="mt-2 border-t border-slate-100 pt-2">
              <p className="mb-1 text-2xs font-bold text-slate-400">담당 인원 · {getTaskWorkers(task).length}명</p>
              {getTaskWorkers(task).length ? (
                <div className="flex flex-wrap gap-x-2 gap-y-1">
                  {getTaskWorkers(task).map(name => (
                    <button
  key={`${task.id}-${name}`}
  type="button"
  onClick={event => { event.stopPropagation(); void handleCallWorker(name); }}
  className="inline-flex items-center gap-1 text-2xs font-medium text-[#243B5A] hover:text-blue-600"
  title="전화 연결"
  aria-label={`${name}님에게 전화 연결`}
>
  {name}
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    className="h-3.5 w-3.5 text-slate-400"
    aria-hidden="true"
  >
    <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z" />
  </svg>
</button>
                  ))}
                </div>
              ) : <span className="text-2xs text-slate-400">미지정</span>}
            </div>
          )}
        </div>
        {!blockReasonOf(task) && (task.status !== 'PENDING' || !canReport(task)) && <span className={`shrink-0 rounded-full px-2.5 py-1 text-2xs font-bold ${task.status === 'IN_PROGRESS' ? 'bg-emerald-100 text-emerald-700' : task.status === 'COMPLETED' ? 'bg-slate-100 text-slate-600' : 'bg-amber-100 text-amber-800'}`}>
          {statusText[task.status] || '대기'}
        </span>}
      </div>
      {blockReasonOf(task) && <p className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-xs font-bold text-rose-800">진행 안 됨 · {blockReasonOf(task)} <span className="font-normal">({splitBlock(task.remarks).time} {splitBlock(task.remarks).by})</span></p>}
      {renderReportButtons(task)}
    </div>
  );

  const renderSection = (title: string, list: EmployeeTask[], emptyText: string) => (
    <section className="space-y-1.5">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-bold text-slate-800">{title}</h3>
        <span className="text-2xs text-slate-400">{list.length}건</span>
      </div>
      {list.length ? <div className="space-y-2">{list.map(task => renderTask(task))}</div> : <p className="rounded-xl border border-dashed bg-white px-3 py-2.5 text-center text-xs text-slate-400" style={{ borderColor: BORDER }}>{emptyText}</p>}
    </section>
  );

  return (
    <div className="w-full space-y-2 px-1 py-1.5 sm:p-2">
      <div className="flex flex-col gap-1.5 px-1 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-extrabold" style={{ color: NAVY }}>{taskView === 'ALL' ? '전체 업무' : taskView === 'PAST' ? '지난 업무' : '내 업무'}</h2>
          <p className="mt-0.5 text-xs" style={{ color: MUTED }}>{userName ? `${userName}님 업무 현황` : '로그인 사용자 확인 필요'}</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex rounded-lg border bg-white p-1" style={{ borderColor: BORDER }}>
            <button type="button" onClick={handleMineViewClick} className={`rounded-md px-3 py-2 text-xs font-bold ${taskView === 'MINE' ? 'text-white' : 'text-slate-500'}`} style={{ background: taskView === 'MINE' ? NAVY : 'transparent' }}>내 업무</button>
            <button type="button" onClick={() => setTaskView('ALL')} className={`rounded-md px-3 py-2 text-xs font-bold ${taskView === 'ALL' ? 'text-white' : 'text-slate-500'}`} style={{ background: taskView === 'ALL' ? NAVY : 'transparent' }}>전체 업무</button>
            <button type="button" onClick={() => setTaskView('PAST')} className={`rounded-md px-3 py-2 text-xs font-bold ${taskView === 'PAST' ? 'text-white' : 'text-slate-500'}`} style={{ background: taskView === 'PAST' ? NAVY : 'transparent' }}>지난 업무</button>
          </div>
          <button type="button" onClick={() => void fetchTasks()} disabled={isLoading} className="rounded-lg border bg-white px-3 py-2 text-xs font-semibold text-slate-600 disabled:opacity-50" style={{ borderColor: BORDER }}>새로고침</button>
        </div>
      </div>

      {notice && (
        <div className="flex items-start justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice('')} className="font-bold text-slate-500">닫기</button>
        </div>
      )}

      {loadError && <p className="rounded-lg bg-red-50 p-3 text-xs text-red-700">업무 조회 오류: {loadError}</p>}
      {isLoading && <p className="py-8 text-center text-xs text-slate-400">업무를 불러오는 중입니다.</p>}

      {!isLoading && safetyConfirmed && taskView === 'PAST' && (
        <div className="space-y-2">
          <p className="rounded-lg border bg-white px-3 py-2 text-2xs" style={{ borderColor: BORDER, color: MUTED }}>
            완료한 내 업무를 3일 전까지 볼 수 있고 비고를 수정할 수 있습니다. 3일이 지나면 목록에서 사라집니다.
          </p>
          {pastTasks.length === 0 ? (
            <p className="rounded-xl border border-dashed bg-white px-3 py-8 text-center text-xs text-slate-400" style={{ borderColor: BORDER }}>최근 3일 이내에 완료한 업무가 없습니다.</p>
          ) : pastTasks.map(task => (
            <div key={task.id} className="rounded-xl border bg-white p-2.5 shadow-sm" style={{ borderColor: BORDER }}>
              <div className="mb-1 flex flex-wrap items-center gap-1.5">
                {task.category && <span className="rounded-md bg-[#EEF2F7] px-2 py-0.5 text-2xs font-bold text-[#243B5A]">{task.category}</span>}
                {task.cargo_hold && <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-2xs font-semibold text-indigo-700">{task.cargo_hold}</span>}
                <span className="rounded-md bg-slate-100 px-2 py-0.5 text-2xs font-semibold text-slate-600">{normalizeTaskDate(task.start_date)}</span>
                {task.time_slot && <span className="rounded-md bg-slate-100 px-2 py-0.5 text-2xs font-semibold text-slate-600">{task.task_type === 'DAILY_OTHER' ? '야간' : task.time_slot}</span>}
                <span className={`rounded-md px-2 py-0.5 text-2xs font-semibold ${task.completion_pending_review ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700'}`}>{task.completion_pending_review ? '관리자 확인 대기' : '완료'}</span>
              </div>
              <p className="break-words text-sm font-bold text-slate-800">{task.title}</p>
              <div className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
                <span className="mb-0.5 block text-2xs font-bold text-slate-400">비고{task.remarks_edited_at ? ' (수정됨)' : ''}</span>
                <span className="whitespace-pre-wrap break-words">{task.remarks || '비고 없음'}</span>
              </div>
              <button type="button" onClick={() => setRemarkEditor({ task, text: task.remarks || '' })} className="mt-2 w-full rounded-lg border py-2.5 text-xs font-bold" style={{ borderColor: NAVY, color: NAVY }}>비고 수정</button>
            </div>
          ))}
        </div>
      )}

      {!isLoading && safetyConfirmed && taskView !== 'PAST' && (
        <>
          <div className="space-y-1.5">
            <CabinWorkEmployee cards={cabinCards} today={today} userId={String(currentUser?.id || '')} onCall={name => void handleCallWorker(name)} />
            {taskView === 'MINE' && missedTasks.length > 0 && (
              <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-2.5 sm:p-3">
                <h3 className="text-sm font-extrabold text-amber-900">완료를 안 누른 지난 업무 {missedTasks.length}건</h3>
                {missedTasks.map(task => <div key={task.id}><p className="mb-1 text-2xs font-bold text-amber-900">{normalizeTaskDate(task.start_date)}</p>{renderTask(task)}</div>)}
              </div>
            )}
            {(taskView === 'ALL' || todayTasks.length > 0 || cabinCards.length === 0) && <div className="rounded-xl border bg-white p-2.5 sm:p-3" style={{ borderColor: BORDER }}>
              <div className="mb-2 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-extrabold" style={{ color: NAVY }}>{taskView === 'ALL' ? '오늘 전체 업무' : '오늘 업무'}</h3>
                  <p className="mt-0.5 text-2xs text-slate-400">{today}</p>
                </div>
                <span className="rounded-full bg-slate-100 px-2.5 py-1 text-2xs font-semibold text-slate-600">{todayTasks.length}건</span>
              </div>
              <div className="space-y-2.5">
                {renderSection('오전 업무', groupedToday.morning, '등록된 오전 업무가 없습니다.')}
                {renderSection('오후 업무', groupedToday.afternoon, '등록된 오후 업무가 없습니다.')}
                {renderSection('종일 업무', groupedToday.allDay, '등록된 종일 업무가 없습니다.')}
                {renderSection('기타 시간대 업무', groupedToday.other, '등록된 기타 시간대 업무가 없습니다.')}
              </div>
            </div>}

            {taskView === 'MINE' && doneTodayTasks.length > 0 && (
              <div className="space-y-2 rounded-xl border bg-white p-2.5 sm:p-3" style={{ borderColor: BORDER }}>
                <h3 className="text-base font-extrabold" style={{ color: NAVY }}>오늘 완료한 업무 {doneTodayTasks.length}건</h3>
                {doneTodayTasks.map(task => (
                  <div key={task.id} className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-2.5">
                    <p className="text-2xs font-semibold text-slate-600">{[task.category, task.cargo_hold, String(task.time_slot || '').split('(')[0]].filter(Boolean).join(' · ')} · {task.completion_pending_review ? '관리자 확인 대기' : '관리자 확인 완료'}</p>
                    <p className="break-words text-sm font-bold text-slate-800">{task.title}</p>
                    {task.remarks && <p className="mt-1 whitespace-pre-wrap break-words text-xs text-slate-600">{task.remarks}</p>}
                    <div className="mt-2 flex gap-2">
                      <button type="button" disabled={saving} onClick={() => setRemarkEditor({ task, text: task.remarks || '' })} className="min-h-11 flex-1 rounded-lg border bg-white text-xs font-bold disabled:opacity-50" style={{ borderColor: NAVY, color: NAVY }}>비고 쓰기</button>
                      {task.completion_pending_review && <button type="button" disabled={saving} onClick={() => undoComplete(task)} className="min-h-11 flex-1 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-600 disabled:opacity-50">완료 취소</button>}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="rounded-xl border bg-white p-2.5 sm:p-3" style={{ borderColor: BORDER }}>
              <div className="mb-2 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-extrabold" style={{ color: NAVY }}>{taskView === 'ALL' ? '내일 전체 업무' : '내일 업무'}</h3>
                  <p className="mt-0.5 text-2xs text-slate-400">{tomorrow}</p>
                </div>
                <span className="rounded-full bg-slate-100 px-2.5 py-1 text-2xs font-semibold text-slate-600">{tomorrowTasks.length}건</span>
              </div>
              {tomorrowTasks.length ? <div className="space-y-2">{tomorrowTasks.map(task => renderTask(task))}</div> : <p className="rounded-xl border border-dashed px-3 py-2.5 text-center text-xs text-slate-400" style={{ borderColor: BORDER }}>등록된 내일 업무가 없습니다.</p>}
            </div>

            <div className="rounded-xl border bg-white p-2.5 sm:p-3" style={{ borderColor: BORDER }}>
              <div className="mb-2 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-extrabold" style={{ color: NAVY }}>야간 자율업무</h3>
                  <p className="mt-0.5 text-2xs text-slate-400">본인이 작성한 야간업무만 표시됩니다.</p>
                </div>
                <button type="button" onClick={() => setNightEditor({ task: null, title: '', description: '', date: today })} className="rounded-lg px-3 py-2 text-xs font-bold text-white" style={{ background: NAVY }}>+ 야간 등록</button>
              </div>
              {nightTasks.length ? <div className="space-y-2">{nightTasks.map(task => (
                <div key={task.id} className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">{renderTask(task, true)}</div>
                  {canEditNightTask(task) && <button type="button" onClick={() => setNightEditor({ task, title: task.title, description: task.description || '', date: task.start_date })} className="shrink-0 rounded-lg border bg-white px-3 py-2 text-xs font-semibold text-slate-600" style={{ borderColor: BORDER }}>수정</button>}
                </div>
              ))}</div> : <p className="rounded-xl border border-dashed px-3 py-2.5 text-center text-xs text-slate-400" style={{ borderColor: BORDER }}>작성한 야간업무가 없습니다.</p>}
            </div>
          </div>
        </>
      )}

      {selectedTask && safetyConfirmed && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/45 p-3" onClick={() => setSelectedTask(null)}>
          <div role="dialog" aria-modal="true" className="max-h-[88dvh] w-full max-w-lg space-y-4 overflow-y-auto rounded-2xl bg-white p-4 shadow-2xl" onClick={event => event.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div><h3 className="text-base font-bold" style={{ color: NAVY }}>{selectedTask.title}</h3>{(selectedTask.category || selectedTask.cargo_hold) && <p className="mt-1 text-xs font-semibold text-slate-600">호선/화물창: {selectedTask.category || '호선 미지정'}{selectedTask.cargo_hold ? ` (${selectedTask.cargo_hold})` : ''}</p>}<p className="mt-1 text-xs text-slate-400">{selectedTask.start_date} {selectedTask.time_slot || ''}</p></div>
              <button type="button" onClick={() => setSelectedTask(null)} className="rounded-lg px-2 py-1 text-lg text-slate-400">×</button>
            </div>
            {selectedTask.description && <p className="whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-sm text-slate-700">{selectedTask.description}</p>}
            {(selectedTask.photo_paths || []).length > 0 && (
              <button type="button" onClick={() => setPhotoViewerTask(selectedTask)} className="w-full rounded-lg border py-3 text-sm font-bold" style={{ borderColor: NAVY, color: NAVY }}>사진 보기 ({(selectedTask.photo_paths || []).length})</button>
            )}
            {selectedTask.remarks && <div><p className="mb-1 text-xs font-bold text-slate-500">비고</p><p className="whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-sm text-slate-700">{selectedTask.remarks}</p></div>}
            {selectedTask.completion_pending_review && <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-700">완료 처리되었으며 관리자 최종 확인을 기다리고 있습니다.</p>}
            {selectedTask.task_type !== 'DAILY' || isAssignedToCurrentUser(selectedTask) ? (
              <>
                {renderReportButtons(selectedTask)}
                <button type="button" onClick={() => setStatusModal({ task: selectedTask, remarks: splitBlock(selectedTask.remarks).rest })} className="min-h-12 w-full rounded-lg border text-sm font-bold" style={{ borderColor: NAVY, color: NAVY }}>비고 쓰기</button>
              </>
            ) : (
              <p className="rounded-lg bg-slate-50 p-3 text-center text-xs text-slate-500">다른 직원에게 배정된 업무입니다. 담당 인원 확인 및 전화 연결만 가능합니다.</p>
            )}
          </div>
        </div>
      )}

      {statusModal && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-900/45 p-3" onClick={() => !saving && setStatusModal(null)}>
          <div role="dialog" aria-modal="true" className="w-full max-w-md space-y-4 rounded-2xl bg-white p-4 shadow-2xl" onClick={event => event.stopPropagation()}>
            <h3 className="text-base font-bold" style={{ color: NAVY }}>비고 쓰기</h3>
            <label className="block space-y-1"><span className="text-xs font-bold text-slate-600">비고</span><textarea value={statusModal.remarks} onChange={event => setStatusModal(prev => prev ? { ...prev, remarks: event.target.value } : prev)} rows={3} className="w-full rounded-lg border border-slate-200 p-3 text-sm outline-none focus:border-slate-400" placeholder="특이사항이나 전달할 내용을 입력하세요." /></label>
            <RemarkTransferPicker key={statusModal.task.id} sourceTitle={statusModal.task.title} source={statusModal.task} onChange={draft => { transferDraftRef.current = draft; }} />
            <div className="flex gap-2"><button type="button" disabled={saving} onClick={() => setStatusModal(null)} className="flex-1 rounded-lg border py-2.5 text-xs font-bold text-slate-600" style={{ borderColor: BORDER }}>취소</button><button type="button" disabled={saving} onClick={() => void saveRemarkOnly()} className="flex-1 rounded-lg py-2.5 text-xs font-bold text-white disabled:opacity-50" style={{ background: NAVY }}>{saving ? '저장 중...' : '저장'}</button></div>
          </div>
        </div>
      )}

      {blockSheet && (
        <div className="fixed inset-0 z-[90] flex items-end justify-center bg-slate-900/45 sm:items-center sm:p-3" onClick={() => !saving && setBlockSheet(null)}>
          <div role="dialog" aria-modal="true" aria-label="진행 안 됨" className="w-full max-w-md space-y-3 rounded-t-2xl bg-white p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl sm:rounded-2xl" onClick={event => event.stopPropagation()}>
            <div>
              <h3 className="text-base font-bold" style={{ color: NAVY }}>왜 진행이 안 됐나요?</h3>
              <p className="mt-0.5 break-words text-xs text-slate-500">{[blockSheet.task.category, blockSheet.task.cargo_hold, blockSheet.task.title].filter(Boolean).join(' · ')}</p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {BLOCK_REASONS.map(reason => <button key={reason} type="button" aria-pressed={blockSheet.reason === reason} onClick={() => setBlockSheet(prev => prev ? { ...prev, reason } : prev)} className={`min-h-12 rounded-lg border text-sm font-bold ${blockSheet.reason === reason ? 'border-rose-700 bg-rose-700 text-white' : 'border-slate-300 bg-white text-slate-700'}`}>{reason}</button>)}
            </div>
            <input value={blockSheet.detail} maxLength={60} aria-label="자세한 내용" placeholder="자세한 내용 (선택)" onChange={event => setBlockSheet(prev => prev ? { ...prev, detail: event.target.value } : prev)} className="min-h-12 w-full rounded-lg border border-slate-300 px-3 text-base outline-none focus:border-slate-500" />
            <div className="flex gap-2">
              <button type="button" disabled={saving} onClick={() => setBlockSheet(null)} className="min-h-12 flex-1 rounded-lg border border-slate-300 text-sm font-bold text-slate-600">취소</button>
              <button type="button" disabled={saving || !blockSheet.reason} onClick={() => void saveBlock()} className="min-h-12 flex-[2] rounded-lg text-sm font-bold text-white disabled:opacity-40" style={{ background: NAVY }}>{saving ? '저장 중...' : '관리자에게 알리기'}</button>
            </div>
          </div>
        </div>
      )}

      {nightEditor && safetyConfirmed && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/45 p-3" onClick={() => !saving && setNightEditor(null)}>
          <div role="dialog" aria-modal="true" className="w-full max-w-md space-y-4 rounded-2xl bg-white p-4 shadow-2xl" onClick={event => event.stopPropagation()}>
            <h3 className="text-base font-bold" style={{ color: NAVY }}>{nightEditor.task ? '야간업무 수정' : '야간업무 등록'}</h3>
            <label className="block space-y-1"><span className="text-xs font-bold text-slate-600">업무명</span><input value={nightEditor.title} onChange={event => setNightEditor(prev => prev ? { ...prev, title: event.target.value } : prev)} className="w-full rounded-lg border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-slate-400" placeholder="야간업무 내용을 입력하세요." /></label>
            <label className="block space-y-1"><span className="text-xs font-bold text-slate-600">업무일</span><input type="date" value={nightEditor.date} onChange={event => setNightEditor(prev => prev ? { ...prev, date: event.target.value } : prev)} className="w-full rounded-lg border border-slate-200 px-3 py-2.5 text-sm" /></label>
            <label className="block space-y-1"><span className="text-xs font-bold text-slate-600">상세 내용</span><textarea value={nightEditor.description} onChange={event => setNightEditor(prev => prev ? { ...prev, description: event.target.value } : prev)} rows={4} className="w-full rounded-lg border border-slate-200 p-3 text-sm outline-none focus:border-slate-400" placeholder="필요한 내용을 입력하세요." /></label>
            <div className="flex gap-2"><button type="button" disabled={saving} onClick={() => setNightEditor(null)} className="flex-1 rounded-lg border py-2.5 text-xs font-bold text-slate-600" style={{ borderColor: BORDER }}>취소</button><button type="button" disabled={saving || !nightEditor.title.trim()} onClick={() => void saveNightTask()} className="flex-1 rounded-lg py-2.5 text-xs font-bold text-white disabled:opacity-50" style={{ background: NAVY }}>{saving ? '저장 중...' : '저장'}</button></div>
          </div>
        </div>
      )}

      {photoViewerTask && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/60 p-3" onClick={() => setPhotoViewerTask(null)}>
          <div role="dialog" aria-modal="true" aria-label="업무 사진" className="max-h-[90dvh] w-full max-w-lg space-y-3 overflow-y-auto rounded-2xl bg-white p-4 shadow-2xl" onClick={event => event.stopPropagation()}>
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
              <div className="min-w-0">
                <h3 className="text-sm font-bold" style={{ color: NAVY }}>업무 사진</h3>
                <p className="truncate text-2xs text-slate-500">{photoViewerTask.title}</p>
              </div>
              <button type="button" onClick={() => setPhotoViewerTask(null)} className="rounded-lg px-2 py-1 text-lg text-slate-400" aria-label="사진 닫기">×</button>
            </div>
            <div className="space-y-3">
              {(photoViewerTask.photo_paths || []).map((path, index) => {
                const { data } = supabase.storage.from('daily-work-photos').getPublicUrl(path);
                return (
                  <a key={path} href={data.publicUrl} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={data.publicUrl} alt={`업무 사진 ${index + 1}`} loading="lazy" className="max-h-[60dvh] w-full object-contain" />
                  </a>
                );
              })}
            </div>
            <p className="text-center text-2xs text-slate-400">사진을 누르면 원본이 새 탭에서 열립니다.</p>
          </div>
        </div>
      )}

      {remarkEditor && (
        <div className="fixed inset-0 z-[100] flex items-end justify-center bg-slate-900/45 sm:items-center sm:p-3" onClick={() => !saving && setRemarkEditor(null)}>
          <div role="dialog" aria-modal="true" className="w-full max-w-md space-y-3 rounded-t-2xl bg-white p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl sm:rounded-2xl" onClick={event => event.stopPropagation()}>
            <h3 className="text-base font-bold" style={{ color: NAVY }}>비고 수정</h3>
            <p className="text-xs text-slate-500"><span className="font-bold text-slate-700">{remarkEditor.task.title}</span> · {normalizeTaskDate(remarkEditor.task.start_date)}</p>
            <textarea autoFocus value={remarkEditor.text} onChange={event => setRemarkEditor(prev => prev ? { ...prev, text: event.target.value } : prev)} rows={5} className="w-full rounded-lg border border-slate-200 p-3 text-sm outline-none focus:border-slate-400" placeholder="특이사항이나 전달할 내용을 입력하세요." />
            <RemarkTransferPicker key={remarkEditor.task.id} sourceTitle={remarkEditor.task.title} source={remarkEditor.task} onChange={draft => { transferDraftRef.current = draft; }} />
            <div className="flex gap-2"><button type="button" disabled={saving} onClick={() => setRemarkEditor(null)} className="flex-1 rounded-lg border py-3 text-xs font-bold text-slate-600" style={{ borderColor: BORDER }}>취소</button><button type="button" disabled={saving} onClick={() => void saveRemark()} className="flex-[2] rounded-lg py-3 text-xs font-bold text-white disabled:opacity-50" style={{ background: NAVY }}>{saving ? '저장 중...' : '저장'}</button></div>
          </div>
        </div>
      )}

      {phoneConfirm && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/45 p-3" onClick={() => setPhoneConfirm(null)}>
          <div role="dialog" aria-modal="true" className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-4 shadow-2xl" onClick={event => event.stopPropagation()}>
            <div><h3 className="text-base font-bold" style={{ color: NAVY }}>전화 연결</h3><p className="mt-2 text-sm text-slate-600">{phoneConfirm.name}님에게 전화 연결하시겠습니까?</p></div>
            <div className="flex gap-2"><button type="button" onClick={() => setPhoneConfirm(null)} className="flex-1 rounded-lg border py-2.5 text-xs font-bold text-slate-600" style={{ borderColor: BORDER }}>취소</button><button type="button" onClick={() => { window.location.href = `tel:${phoneConfirm.phone}`; setPhoneConfirm(null); }} className="flex-1 rounded-lg py-2.5 text-xs font-bold text-white" style={{ background: NAVY }}>전화하기</button></div>
          </div>
        </div>
      )}

      {!safetyConfirmed && !isLoading && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/60 p-3">
          <div role="dialog" aria-modal="true" aria-label="작업 시작 전 안전 확인" className="w-full max-w-lg space-y-4 rounded-2xl border bg-white p-5 shadow-2xl" style={{ borderColor: BORDER }}>
            <div className="border-b pb-3" style={{ borderColor: BORDER }}>
              <h3 className="text-base font-extrabold" style={{ color: NAVY }}>작업 시작 전 안전 확인</h3>
              <p className="mt-1 text-xs text-slate-500">오늘 업무를 확인하기 전에 아래 안전 안내를 읽어주세요.</p>
            </div>
            <ul className="space-y-3 text-sm leading-relaxed text-slate-700">
              <li className="rounded-lg border p-3" style={{ borderColor: BORDER }}>안전 관련 사진(허가서, 레일거치 신고서)을 안전 관리자에게 전송 확인</li>
              <li className="rounded-lg border p-3" style={{ borderColor: BORDER }}>안전벨트 후크 상태 점검 확인</li>
              <li className="rounded-lg border p-3" style={{ borderColor: BORDER }}>안전줄 상태 점검 확인</li>
              <li className="rounded-lg border p-3" style={{ borderColor: BORDER }}>개인 안전보호구(보안경, 마스크 등) 착용 확인</li>
            </ul>
            <p className="text-2xs text-slate-500">이 화면은 안전 안내를 표시하기 위한 것으로, 서명이나 별도 확인 기록은 저장하지 않습니다.</p>
            <label className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2.5 text-xs font-medium text-slate-600">
              <input
                type="checkbox"
                checked={hideSafetyToday}
                onChange={event => setHideSafetyToday(event.target.checked)}
                className="h-4 w-4 accent-[#243B5A]"
              />
              오늘 보이지 않기
            </label>
            <button type="button" onClick={confirmSafety} className="w-full rounded-lg py-3 text-sm font-bold text-white" style={{ background: NAVY }}>확인</button>
          </div>
        </div>
      )}
    </div>
  );
}
