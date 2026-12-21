// app/api/leaks/route.ts
// Status > Leak 현황 API — 관리자 전용 (로그인 세션 쿠키 검증 후 service role로 접근)
//  GET    : Leak 목록
//  POST   : 등록 (multipart: data=JSON, photo_location / photo_reaction / photo_defect 파일)
//  PATCH  : 수정 (multipart: data=JSON(id 포함, keepPhotos), 새 사진 파일)
//  DELETE : 삭제 (JSON: { id })
// leak_records 테이블은 RLS만 켜고 정책이 없어 브라우저(anon)에서 직접 읽고 쓸 수 없습니다.
import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AUTH_COOKIE_NAME, getSupabaseAdmin, verifySessionToken } from '@/lib/authSecurity';
import {
  LEAK_BUCKET,
  LEAK_SLOTS,
  LEAK_TANKS,
  STATIC_PREFIX,
  shipKindOf,
  type LeakPhoto,
  type LeakPhotoSlot,
  type LeakTank,
} from '@/lib/leak';

export const runtime = 'nodejs';

const TABLE = 'leak_records';
const MAX_FILE_BYTES = 1024 * 1024; // 화면에서 500KB 이하로 줄여서 보냄
const EXT_BY_TYPE: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

const clean = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);
const json = (body: unknown, status = 200) => NextResponse.json(body, { status });

async function requireAdmin(request: NextRequest) {
  let supabase: SupabaseClient;
  try {
    supabase = getSupabaseAdmin();
  } catch {
    return { error: json({ error: '서버 환경변수(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)가 없습니다.' }, 500) };
  }
  const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
  const session = token ? verifySessionToken(token) : null;
  if (!session) return { error: json({ error: '로그인이 필요합니다.' }, 401) };
  const { data } = await supabase.from('app_users').select('id, name, role, is_suspended').eq('id', session.sub).maybeSingle();
  const user = data as { name?: string; role?: string; is_suspended?: boolean } | null;
  if (!user || user.is_suspended || String(user.role || '').trim().toUpperCase() !== 'ADMIN') {
    return { error: json({ error: 'Leak 현황은 관리자 계정만 사용할 수 있습니다.' }, 403) };
  }
  return { supabase, userName: clean(user.name, 60) };
}

type Fields = {
  ship_no: string;
  tank: LeakTank;
  level: string;
  wall: string;
  welding: string;
  defect: string;
  leak_value: string;
  note: string;
  official: boolean;
  map_x: number | null;
  map_y: number | null;
};

async function parseFields(supabase: SupabaseClient, raw: Record<string, unknown>): Promise<{ fields?: Fields; error?: string }> {
  const ship_no = clean(raw.ship_no, 20);
  if (!ship_no) return { error: '호선을 선택해 주세요.' };
  const { data: ship } = await supabase.from('ships').select('ship_no, ship_name').eq('ship_no', ship_no).maybeSingle();
  if (!ship) return { error: `등록된 호선이 아닙니다: ${ship_no}` };
  const kind = shipKindOf((ship as { ship_name?: string }).ship_name);
  const tank = clean(raw.tank, 4).toUpperCase() as LeakTank;
  if (!LEAK_TANKS.includes(tank)) return { error: 'TK를 선택해 주세요.' };
  if (kind === 'LNG' && tank === 'DF') return { error: 'LNG 호선은 TK1~TK4 중에서 선택해 주세요.' };
  if (kind !== 'LNG' && tank !== 'DF') return { error: 'DF 호선은 DF 탱크로만 등록할 수 있습니다.' };
  const num = (v: unknown) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n < 5000 ? Math.round(n * 10) / 10 : null;
  };
  const map_x = num(raw.map_x);
  const map_y = num(raw.map_y);
  return {
    fields: {
      ship_no,
      tank,
      level: clean(raw.level, 20),
      wall: clean(raw.wall, 20),
      welding: clean(raw.welding, 40),
      defect: clean(raw.defect, 40),
      leak_value: clean(raw.leak_value, 40),
      note: clean(raw.note, 300),
      official: raw.official !== false,
      // DF NH3는 아직 도면이 없어 위치를 저장하지 않음
      map_x: kind !== 'DF-NH3' && map_x !== null && map_y !== null ? map_x : null,
      map_y: kind !== 'DF-NH3' && map_x !== null && map_y !== null ? map_y : null,
    },
  };
}

function parseKeepPhotos(raw: unknown, current: LeakPhoto[]): LeakPhoto[] {
  if (!Array.isArray(raw)) return [];
  const allowed = new Set(current.map((p) => p.path));
  const out: LeakPhoto[] = [];
  for (const item of raw) {
    const path = clean((item as LeakPhoto)?.path, 300);
    const slot = (item as LeakPhoto)?.slot;
    if (allowed.has(path) && LEAK_SLOTS.includes(slot) && !out.some((p) => p.slot === slot)) {
      out.push(current.find((p) => p.path === path)!);
    }
  }
  return out;
}

async function uploadPhotos(supabase: SupabaseClient, form: FormData, id: string, skip: Set<LeakPhotoSlot>) {
  const added: LeakPhoto[] = [];
  for (const slot of LEAK_SLOTS) {
    if (skip.has(slot)) continue;
    const file = form.get(`photo_${slot}`);
    if (!file || typeof (file as File).arrayBuffer !== 'function') continue;
    const image = file as File;
    const ext = EXT_BY_TYPE[image.type];
    if (!ext) throw new Error('jpg, png, webp 사진만 올릴 수 있습니다.');
    if (image.size > MAX_FILE_BYTES) throw new Error('사진 용량이 너무 큽니다. (최대 1MB)');
    const path = `${id}/${slot}-${randomUUID().slice(0, 8)}.${ext}`;
    const { error } = await supabase.storage
      .from(LEAK_BUCKET)
      .upload(path, new Uint8Array(await image.arrayBuffer()), { contentType: image.type, upsert: false, cacheControl: '31536000' });
    if (error) throw new Error(`사진 저장 실패: ${error.message}`);
    const w = Number(form.get(`photo_${slot}_w`)) || undefined;
    const h = Number(form.get(`photo_${slot}_h`)) || undefined;
    added.push({ slot, path, w, h });
  }
  return added;
}

async function removeStoragePhotos(supabase: SupabaseClient, photos: LeakPhoto[]) {
  const paths = photos.map((p) => p.path).filter((p) => p && !p.startsWith(STATIC_PREFIX));
  if (paths.length) await supabase.storage.from(LEAK_BUCKET).remove(paths);
}

const order = (photos: LeakPhoto[]) => [...photos].sort((a, b) => LEAK_SLOTS.indexOf(a.slot) - LEAK_SLOTS.indexOf(b.slot));

export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdmin(request);
    if (auth.error) return auth.error;
    const { data, error } = await auth.supabase!
      .from(TABLE)
      .select('*')
      .order('ship_no', { ascending: true })
      .order('created_at', { ascending: true })
      .limit(2000);
    if (error) return json({ error: `Leak 목록 조회 실패: ${error.message}` }, 500);
    return json({ records: data || [] });
  } catch (err) {
    console.error('leaks GET 오류:', err);
    return json({ error: (err as Error)?.message || 'Leak 목록을 불러오지 못했습니다.' }, 500);
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (auth.error) return auth.error;
  const supabase = auth.supabase!;
  const id = randomUUID();
  let uploaded: LeakPhoto[] = [];
  try {
    const form = await request.formData();
    const raw = JSON.parse(String(form.get('data') || '{}'));
    const { fields, error } = await parseFields(supabase, raw);
    if (!fields) return json({ error }, 400);
    uploaded = await uploadPhotos(supabase, form, id, new Set());
    const { data, error: insertError } = await supabase
      .from(TABLE)
      .insert({ id, ...fields, photos: order(uploaded), created_by: auth.userName, updated_by: auth.userName })
      .select('*')
      .single();
    if (insertError) throw new Error(`등록 실패: ${insertError.message}`);
    return json({ record: data });
  } catch (err) {
    await removeStoragePhotos(supabase, uploaded);
    console.error('leaks POST 오류:', err);
    return json({ error: (err as Error)?.message || '등록하지 못했습니다.' }, 500);
  }
}

export async function PATCH(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (auth.error) return auth.error;
  const supabase = auth.supabase!;
  let uploaded: LeakPhoto[] = [];
  try {
    const form = await request.formData();
    const raw = JSON.parse(String(form.get('data') || '{}'));
    const id = clean(raw.id, 40);
    const { data: current } = await supabase.from(TABLE).select('id, photos').eq('id', id).maybeSingle();
    if (!current) return json({ error: '이미 삭제된 Leak입니다.' }, 404);
    const { fields, error } = await parseFields(supabase, raw);
    if (!fields) return json({ error }, 400);
    const currentPhotos = ((current as { photos?: LeakPhoto[] }).photos || []) as LeakPhoto[];
    const keep = parseKeepPhotos(raw.keepPhotos, currentPhotos);
    uploaded = await uploadPhotos(supabase, form, id, new Set(keep.map((p) => p.slot)));
    const photos = order([...keep, ...uploaded]);
    const { data, error: updateError } = await supabase
      .from(TABLE)
      .update({ ...fields, photos, updated_by: auth.userName, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .single();
    if (updateError) throw new Error(`수정 실패: ${updateError.message}`);
    const keptPaths = new Set(photos.map((p) => p.path));
    await removeStoragePhotos(supabase, currentPhotos.filter((p) => !keptPaths.has(p.path)));
    return json({ record: data });
  } catch (err) {
    await removeStoragePhotos(supabase, uploaded);
    console.error('leaks PATCH 오류:', err);
    return json({ error: (err as Error)?.message || '수정하지 못했습니다.' }, 500);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const auth = await requireAdmin(request);
    if (auth.error) return auth.error;
    const supabase = auth.supabase!;
    const body = await request.json().catch(() => ({}));
    const id = clean((body as { id?: string }).id, 40);
    const { data: current } = await supabase.from(TABLE).select('id, photos').eq('id', id).maybeSingle();
    if (!current) return json({ ok: true });
    const { error } = await supabase.from(TABLE).delete().eq('id', id);
    if (error) return json({ error: `삭제 실패: ${error.message}` }, 500);
    await removeStoragePhotos(supabase, ((current as { photos?: LeakPhoto[] }).photos || []) as LeakPhoto[]);
    return json({ ok: true });
  } catch (err) {
    console.error('leaks DELETE 오류:', err);
    return json({ error: (err as Error)?.message || '삭제하지 못했습니다.' }, 500);
  }
}
