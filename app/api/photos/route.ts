import { randomUUID } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { AUTH_COOKIE_NAME, getSupabaseAdmin, verifySessionToken } from '@/lib/authSecurity';

export const runtime = 'nodejs';

// 업무·안전확인·프로필 사진의 등록과 삭제는 이 API에서 로그인 세션과 권한을 확인합니다.
// 업무·안전확인 사진은 여기서 바로 저장합니다(장당 Supabase 호출 1회).
// 프로필 사진은 Vercel 요청 한도(4.5MB)를 넘을 수 있어 1회용 업로드 주소만 발급합니다.
const WORK_BUCKET = 'daily-work-photos';
const SAFETY_BUCKET = 'daily-work-safety-photos';
const PROFILE_BUCKET = 'profile-photos';
const MAX_UPLOADS = 20;
const MAX_REMOVES = 200;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const TASK_ID = new RegExp(`^${UUID}$`, 'i');
const WORK_PATH = new RegExp(`^${UUID}/${UUID}\\.jpg$`, 'i');
const SAFETY_PATH = new RegExp(`^${UUID}/([^/]+)/${UUID}\\.jpg$`, 'i');

const fail = (error: string, status: number) => NextResponse.json({ success: false, error }, { status });
const norm = (value: unknown) => String(value ?? '').trim().toLowerCase();

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
    const session = token ? verifySessionToken(token) : null;
    if (!session) return fail('로그인이 만료되었습니다. 다시 로그인해 주세요.', 401);

    const supabase = getSupabaseAdmin();
    const { data: actor, error: actorError } = await supabase
      .from('app_users')
      .select('id, name, role, department, is_suspended')
      .eq('id', session.sub)
      .maybeSingle();
    if (actorError) throw new Error(actorError.message);
    if (!actor || actor.is_suspended || actor.department === '퇴사자') {
      return fail('로그인이 만료되었습니다. 다시 로그인해 주세요.', 401);
    }
    const actorId = String(actor.id);
    const role = String(actor.role || '').trim().toUpperCase();
    const isHrAdmin = ['ADMIN', 'SUPER_ADMIN'].includes(role);
    const isWorkAdmin = isHrAdmin || role === 'WORK_ADMIN';

    const form = (request.headers.get('content-type') || '').startsWith('multipart/form-data')
      ? await request.formData().catch(() => null)
      : null;
    const body = form
      ? { action: 'upload', kind: form.get('kind'), taskId: form.get('taskId') } as Record<string, unknown>
      : await request.json().catch(() => null);
    const action = String(body?.action || '');
    const kind = String(body?.kind || '');

    if (action === 'upload') {
      if (kind === 'profile') {
        const userId = String(body?.userId || '').trim();
        const extension = String(body?.extension || '');
        if (!userId || /[/\\]|\.\./.test(userId) || !['jpg', 'png', 'webp'].includes(extension)) {
          return fail('사진 정보가 올바르지 않습니다.', 400);
        }
        if (!isHrAdmin && userId !== actorId) return fail('본인 사진만 변경할 수 있습니다.', 403);
        const path = `${userId}/profile.${extension}`;
        const { data, error } = await supabase.storage.from(PROFILE_BUCKET).createSignedUploadUrl(path, { upsert: true });
        if (error || !data) throw new Error(error?.message || '업로드 주소 발급 실패');
        return NextResponse.json({ success: true, upload: { path, token: data.token } }, { headers: { 'Cache-Control': 'no-store' } });
      }

      if (kind !== 'work' && kind !== 'safety') return fail('지원하지 않는 사진 종류입니다.', 400);
      if (kind === 'work' && !isWorkAdmin) return fail('관리자만 업무 사진을 등록할 수 있습니다.', 403);
      const taskId = String(body?.taskId || '');
      const files = (form?.getAll('files') || []).filter((file): file is File => file instanceof File);
      if (!TASK_ID.test(taskId) || files.length === 0 || files.length > MAX_UPLOADS || files.some((file) => file.type !== 'image/jpeg')) {
        return fail('사진 정보가 올바르지 않습니다.', 400);
      }
      if (kind === 'safety') {
        const { data: task, error: taskError } = await supabase
          .from('tasks')
          .select('assigned_names, day_workers, evening_workers, night_workers')
          .eq('id', taskId)
          .maybeSingle();
        if (taskError) throw new Error(taskError.message);
        if (!task) return fail('업무를 찾을 수 없습니다.', 404);
        const names = [task.assigned_names, task.day_workers, task.evening_workers, task.night_workers]
          .flatMap((list) => (Array.isArray(list) ? list : []))
          .map(norm);
        if (!norm(actor.name) || !names.includes(norm(actor.name))) {
          return fail('사진은 해당 업무에 배정된 담당자만 첨부할 수 있습니다.', 403);
        }
      }

      const bucket = kind === 'work' ? WORK_BUCKET : SAFETY_BUCKET;
      const folder = kind === 'work' ? taskId : `${taskId}/${actorId}`;
      const saved: string[] = [];
      for (const file of files) {
        const path = `${folder}/${randomUUID()}.jpg`;
        const { error } = await supabase.storage.from(bucket).upload(path, file, { contentType: 'image/jpeg', upsert: false });
        if (error) {
          console.error('사진 저장 오류:', error.message);
          if (saved.length > 0) await supabase.storage.from(bucket).remove(saved); // 일부만 저장된 사진 정리
          return fail('사진을 저장하지 못했습니다.', 500);
        }
        saved.push(path);
      }
      return NextResponse.json({ success: true, paths: saved });
    }

    if (action === 'remove') {
      const paths: string[] = Array.isArray(body?.paths) ? body.paths.map((path: unknown) => String(path ?? '')) : [];
      if (paths.length === 0 || paths.length > MAX_REMOVES) return fail('삭제할 사진을 확인해 주세요.', 400);

      let bucket = '';
      if (kind === 'work') {
        if (!isWorkAdmin) return fail('관리자만 업무 사진을 삭제할 수 있습니다.', 403);
        if (!paths.every((path) => WORK_PATH.test(path))) return fail('사진 경로가 올바르지 않습니다.', 400);
        bucket = WORK_BUCKET;
      } else if (kind === 'safety') {
        // 저장에 실패했을 때 본인이 방금 올린 사진을 정리할 수 있도록 본인 경로는 허용합니다.
        const owners = paths.map((path) => SAFETY_PATH.exec(path)?.[1]);
        if (owners.some((owner) => !owner)) return fail('사진 경로가 올바르지 않습니다.', 400);
        if (!isWorkAdmin && owners.some((owner) => owner !== actorId)) return fail('본인이 올린 사진만 삭제할 수 있습니다.', 403);
        bucket = SAFETY_BUCKET;
      } else {
        return fail('지원하지 않는 사진 종류입니다.', 400);
      }

      const { error } = await supabase.storage.from(bucket).remove(paths);
      if (error) {
        console.error('사진 삭제 오류:', error.message);
        return fail('사진을 삭제하지 못했습니다.', 500);
      }
      return NextResponse.json({ success: true });
    }

    return fail('지원하지 않는 요청입니다.', 400);
  } catch (error) {
    console.error('사진 API 오류:', error instanceof Error ? error.message : 'unknown');
    return fail('사진 처리 중 서버 오류가 발생했습니다.', 500);
  }
}
