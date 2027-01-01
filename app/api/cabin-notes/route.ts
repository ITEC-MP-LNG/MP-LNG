// CABIN 근무 특이사항: 근무자가 적고, '관리자에게 전달'을 고르면 관리자에게 푸시를 보냅니다.
//  mine   : 내 CABIN 근무(날짜·호선)에 적힌 특이사항
//  add    : 특이사항 등록 (그 CABIN 업무에 배정된 사람과 관리자만, 오늘과 어제 근무만)
//  delete : 본인이 적은 것 또는 관리자
//  list   : 최근 특이사항 (관리자)
import { after, NextRequest, NextResponse } from 'next/server';
import { AUTH_COOKIE_NAME, getSupabaseAdmin, verifySessionToken } from '@/lib/authSecurity';
import { findActiveAdmins, koreaToday, sendPushToUsers } from '@/lib/push';
import { cabinShipKey } from '@/lib/cabin';
import { cabinOf, SCHEDULE_ENABLED, shiftDate } from '@/lib/workSchedule';

export const runtime = 'nodejs';

const COLUMNS = 'id, work_date, ship, title, content, notified, author_id, author_name, created_at';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f-]{36}$/i;
const fail = (error: string, status: number) => NextResponse.json({ success: false, error }, { status });
const ok = (body: Record<string, unknown>) => NextResponse.json({ success: true, ...body }, { headers: { 'Cache-Control': 'no-store' } });
const norm = (value: unknown) => String(value || '').trim().toLowerCase();

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
    const session = token ? verifySessionToken(token) : null;
    if (!session) return fail('로그인이 만료되었습니다. 다시 로그인해 주세요.', 401);
    const body = await request.json().catch(() => null);
    const db = getSupabaseAdmin();
    const { data: me, error: meError } = await db.from('app_users').select('id, name, role, is_suspended, department').eq('id', session.sub).maybeSingle();
    if (meError) throw meError;
    if (!me || me.is_suspended || me.department === '퇴사자') return fail('로그인이 만료되었습니다. 다시 로그인해 주세요.', 401);
    const isAdmin = ['ADMIN', 'SUPER_ADMIN', 'WORK_ADMIN'].includes(String(me.role || '').trim().toUpperCase());
    const today = koreaToday();

    if (body?.action === 'list') {
      if (!isAdmin) return fail('관리자만 볼 수 있습니다.', 403);
      const { data, error } = await db.from('cabin_notes').select(COLUMNS).gte('work_date', shiftDate(today, -14)).order('created_at', { ascending: false }).limit(100);
      if (error) throw error;
      return ok({ notes: data });
    }

    if (body?.action === 'mine') {
      const ships = Array.isArray(body.ships) ? body.ships.map(String).slice(0, 10) : [];
      if (!ships.length) return ok({ notes: [] });
      const { data, error } = await db.from('cabin_notes').select(COLUMNS).gte('work_date', shiftDate(today, -1)).lte('work_date', today).in('ship', ships).order('created_at', { ascending: true }).limit(100);
      if (error) throw error;
      return ok({ notes: data });
    }

    if (body?.action === 'delete') {
      if (!UUID.test(String(body.id || ''))) return fail('지울 내용을 확인해 주세요.', 400);
      let query = db.from('cabin_notes').delete().eq('id', body.id);
      if (!isAdmin) query = query.eq('author_id', String(me.id));
      const { data, error } = await query.select('id');
      if (error) throw error;
      return data?.length ? ok({}) : fail('본인이 적은 내용만 지울 수 있습니다.', 403);
    }

    if (body?.action !== 'add') return fail('지원하지 않는 요청입니다.', 400);
    const content = String(body.content || '').trim();
    const date = String(body.date || '');
    if (!content || content.length > 1000) return fail('특이사항을 1000자 이내로 적어 주세요.', 400);
    if (!DATE.test(date) || date > today || date < shiftDate(today, -1)) return fail('오늘과 어제 근무에만 적을 수 있습니다.', 400);

    let ship = '';
    let title = '';
    let tank = '';
    let taskId: string | null = null;
    if (body.taskId) {
      if (!UUID.test(String(body.taskId))) return fail('업무를 확인해 주세요.', 400);
      const { data: task, error } = await db.from('tasks').select('id, title, category, cargo_hold, task_type, start_date, end_date, day_workers, evening_workers, night_workers').eq('id', body.taskId).maybeSingle();
      if (error) throw error;
      if (!task || task.task_type !== 'CABIN' || task.start_date > date || (task.end_date || task.start_date) < date) return fail('업무를 찾을 수 없습니다. 새로고침해 주세요.', 404);
      const workers = [...(task.day_workers || []), ...(task.evening_workers || []), ...(task.night_workers || [])].map(norm);
      if (!isAdmin && (!norm(me.name) || !workers.includes(norm(me.name)))) return fail('배정된 근무자만 적을 수 있습니다.', 403);
      ship = cabinShipKey(task.category);
      title = task.title || '';
      tank = task.cargo_hold || '';
      taskId = task.id;
    } else {
      if (!SCHEDULE_ENABLED) return fail('업무를 찾을 수 없습니다. 새로고침해 주세요.', 404);
      const { data: row, error } = await db.from('work_schedule_rows').select('days').eq('month', date.slice(0, 7)).eq('user_id', String(me.id)).maybeSingle();
      if (error) throw error;
      const cabin = cabinOf(String(row?.days?.[String(Number(date.slice(8)))] || ''));
      if (!cabin || cabin.ship !== String(body.ship || '')) return fail('그날 CABIN 근무자만 적을 수 있습니다.', 403);
      ship = cabin.ship;
      title = String(body.title || '').slice(0, 200);
    }
    const notify = body.notify === true;
    const { data: note, error } = await db.from('cabin_notes').insert({
      work_date: date, ship, task_id: taskId, title: title || null, content, notified: notify, author_id: String(me.id), author_name: me.name || '이름 미확인',
    }).select(COLUMNS).single();
    if (error) throw error;

    if (notify) after(async () => {
      try {
        const admins = (await findActiveAdmins(db)).map((user) => user.id).filter((id) => id !== String(me.id));
        await sendPushToUsers(db, admins, {
          title: `[CABIN 특이사항] ${[ship, tank].filter(Boolean).join(' ')}`,
          body: `${me.name}: ${content.slice(0, 200)}`,
          tag: `cabin-note-${note.id}`,
        });
      } catch (pushError) {
        console.error('CABIN 특이사항 알림 발송 실패:', pushError instanceof Error ? pushError.message : 'unknown');
      }
    });
    return ok({ note });
  } catch (error) {
    console.error('CABIN 특이사항 오류:', error instanceof Error ? error.message : (error as { message?: string })?.message || 'unknown');
    return fail('처리하지 못했습니다. 잠시 후 다시 시도해 주세요.', 500);
  }
}
