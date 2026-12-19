// 주간업무 ↔ 일일업무 상태 연동
// [주간 불러오기]로 만든 일일업무는 원래 주간업무와 일자·업무명·호선·화물창이 같습니다.
// 일일업무의 상태가 바뀌면, 이 네 가지가 모두 같은 주간업무의 상태도 똑같이 맞춥니다.
// (별도 연결 컬럼 없이 동작하므로 DB 변경이 필요 없습니다.)

type TaskStatusValue = 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';

export interface WeeklyLinkSource {
  task_type?: string | null;
  title?: string | null;
  start_date?: string | null;
  category?: string | null;
  cargo_hold?: string | null;
}

export interface WeeklyStatusPatch {
  status: TaskStatusValue;
  completed_by_id?: string | null;
  completed_by_name?: string | null;
  completed_at?: string | null;
}

// 연동 대상이면 업데이트된 주간업무 id 목록을, 아니면 빈 배열을 돌려줍니다. 실패해도 화면 동작은 막지 않습니다.
export async function syncLinkedWeeklyStatus(
  client: { from: (table: string) => any }, // eslint-disable-line @typescript-eslint/no-explicit-any
  dailyTask: WeeklyLinkSource,
  patch: WeeklyStatusPatch
): Promise<string[]> {
  if (dailyTask.task_type !== 'DAILY') return [];
  const title = String(dailyTask.title || '').trim();
  const date = String(dailyTask.start_date || '').slice(0, 10);
  if (!title || !date) return [];

  try {
    let query = client.from('tasks')
      .update(patch)
      .eq('task_type', 'WEEKLY')
      .eq('start_date', date)
      .eq('title', title);
    query = dailyTask.category ? query.eq('category', dailyTask.category) : query.is('category', null);
    query = dailyTask.cargo_hold ? query.eq('cargo_hold', dailyTask.cargo_hold) : query.is('cargo_hold', null);
    const { data, error } = await query.select('id');
    if (error) {
      console.warn('[주간업무 상태 연동] 실패:', error.message);
      return [];
    }
    return (data || []).map((row: { id: string }) => row.id);
  } catch (err) {
    console.warn('[주간업무 상태 연동] 오류:', err);
    return [];
  }
}
