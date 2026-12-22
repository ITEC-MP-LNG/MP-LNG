// 사진 등록·삭제는 서버(/api/photos)에서 권한을 확인한 뒤 처리합니다.
// 브라우저에서 supabase.storage로 직접 upload/remove 하지 마세요. (DB에서 차단됨)
import { supabase } from '@/lib/supabase';

type PhotosResult = { paths?: string[]; upload?: { path: string; token: string } };

// Vercel 요청 한도는 4.5MB이므로 여유를 두고 나눠 보냅니다.
const MAX_BATCH_BYTES = 4 * 1024 * 1024;
const MAX_BATCH_FILES = 20;

async function callPhotosApi(payload: FormData | Record<string, unknown>): Promise<PhotosResult> {
  const isForm = payload instanceof FormData;
  const response = await fetch('/api/photos', {
    method: 'POST',
    credentials: 'include',
    ...(isForm ? {} : { headers: { 'Content-Type': 'application/json' } }),
    body: isForm ? payload : JSON.stringify(payload),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.success) throw new Error(result?.error || '사진을 처리하지 못했습니다.');
  return result;
}

/** 업무·안전확인 사진을 올립니다. 저장된 경로는 uploadedPaths에 담겨, 중간에 실패해도 정리할 수 있습니다. */
export async function uploadTaskPhotos(kind: 'work' | 'safety', taskId: string, files: File[], uploadedPaths: string[]): Promise<void> {
  const batches: File[][] = [];
  let bytes = 0;
  for (const file of files) {
    const last = batches[batches.length - 1];
    if (last && last.length < MAX_BATCH_FILES && bytes + file.size <= MAX_BATCH_BYTES) {
      last.push(file);
      bytes += file.size;
    } else {
      batches.push([file]);
      bytes = file.size;
    }
  }
  for (const batch of batches) {
    const form = new FormData();
    form.append('kind', kind);
    form.append('taskId', taskId);
    batch.forEach((file) => form.append('files', file));
    const { paths = [] } = await callPhotosApi(form);
    uploadedPaths.push(...paths);
    if (paths.length !== batch.length) throw new Error('사진 저장 결과를 확인하지 못했습니다.');
  }
}

/** 프로필 사진을 올리고 저장된 경로를 돌려줍니다. */
export async function uploadProfilePhotoFile(userId: string, extension: 'jpg' | 'png' | 'webp', file: File, cacheControl: string): Promise<string> {
  const { upload } = await callPhotosApi({ action: 'upload', kind: 'profile', userId, extension });
  if (!upload) throw new Error('사진 업로드 주소를 받지 못했습니다.');
  const { error } = await (supabase.storage.from('profile-photos') as any).uploadToSignedUrl(
    upload.path, upload.token, file, { contentType: file.type, cacheControl }
  );
  if (error) throw error;
  return upload.path;
}

/** 사진을 삭제합니다. 실패하면 예외 대신 error를 돌려줍니다. */
export async function removeTaskPhotos(kind: 'work' | 'safety', paths: string[]): Promise<{ error: Error | null }> {
  if (paths.length === 0) return { error: null };
  try {
    await callPhotosApi({ action: 'remove', kind, paths });
    return { error: null };
  } catch (error) {
    return { error: error instanceof Error ? error : new Error('사진을 삭제하지 못했습니다.') };
  }
}
