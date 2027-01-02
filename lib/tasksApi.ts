// 업무(tasks)·휴지통(task_trash) 저장과 삭제는 서버(/api/tasks)에서 권한을 확인한 뒤 처리합니다.
// 브라우저에서 supabase로 직접 insert/update/delete 하지 마세요. 조회(select)는 그대로 씁니다.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Fields = Record<string, any>;
type TasksResult = { rows?: any[]; ids?: string[]; weeklyIds?: string[] };

async function callTasksApi(action: string, payload: Fields): Promise<{ data: TasksResult; error: Error | null }> {
  try {
    const response = await fetch('/api/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ action, payload }),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result?.success) return { data: {}, error: new Error(result?.error || '서버에서 처리하지 못했습니다.') };
    return { data: result, error: null };
  } catch {
    return { data: {}, error: new Error('서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.') };
  }
}

const oneRow = async (action: string, payload: Fields) => {
  const { data, error } = await callTasksApi(action, payload);
  return { data: data.rows?.[0] ?? null, weeklyIds: data.weeklyIds || [], error };
};
const idRows = async (action: string, payload: Fields) => {
  const { data, error } = await callTasksApi(action, payload);
  return { data: (data.ids || []).map((id) => ({ id })), error };
};

// ── 직원: 본인 업무만 ──
/** notifyBlocked: '진행 안 됨'이면 관리자에게 푸시를 보냅니다. */
export const saveMyTaskStatus = (id: string, status: string, remarks: string, notifyBlocked = false) => oneRow('my-status', { id, status, remarks, ...(notifyBlocked ? { notifyBlocked } : {}) });
export const saveMyTaskRemarks = (id: string, remarks: string) => oneRow('my-remarks', { id, remarks });
export const saveMyNightTask = (task: { id?: string; title: string; description: string; date: string }) => oneRow('my-night', task);

/** 저장된 비고를 이미 등록된 예정 업무의 '업무 내용'에 덧붙입니다. (transferIds는 관리자가 대기 비고를 넣을 때) */
export const forwardRemark = async (payload: { sourceId?: string; transferIds?: string[]; taskIds: string[] }) => {
  const { data, error } = await callTasksApi('forward-remark', payload);
  return { data: data.rows || [], error };
};

// ── 관리자 ──
/** 조건(ifStatus, ifPendingReview)에 맞지 않으면 저장하지 않고 data가 null입니다. weekly: 연결된 주간업무 상태도 함께 저장합니다. */
export const updateTask = (id: string, changes: Fields, options: { ifStatus?: string; ifPendingReview?: boolean; weekly?: boolean } = {}) =>
  oneRow('update', { id, changes, ...options });
export const insertTasks = async (rows: Fields[]) => {
  const { data, error } = await callTasksApi('insert', { rows });
  return { data: data.rows || [], error };
};
export const excludeTaskWorkers = (items: { id: string; assigned_names: string[] }[]) => idRows('exclude-workers', { items });
/** 휴지통 보관과 삭제를 함께 처리합니다. */
export const deleteTasks = (ids: string[]) => idRows('delete', { ids });
export const deleteWeeklyTasksOfMonth = (month: string) => idRows('delete-weekly-month', { month });
export const listTaskTrash = async () => {
  const { data, error } = await callTasksApi('trash-list', {});
  return { data: data.rows || [], error };
};
export const restoreTaskFromTrash = (id: string) => oneRow('trash-restore', { id });
export const purgeTaskFromTrash = (id: string) => oneRow('trash-purge', { id });
