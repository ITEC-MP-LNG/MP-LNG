// 현장 PC 연결: 로그인한 사람이 그 PC에서만 쓸 연결 키를 받습니다. 키는 이 응답에서 한 번만 나오고 DB에는 해시만 남습니다.
import { createHash, randomBytes } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { monitorUser } from '@/lib/shipMonitorServer';
import { SHIP_MONITOR_ENABLED } from '@/lib/shipMonitor';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  if (!SHIP_MONITOR_ENABLED) return NextResponse.json({ error: '아직 사용하지 않는 기능입니다.' }, { status: 404 });
  try {
    const user = await monitorUser(request);
    if (!user) return NextResponse.json({ success: false, error: '로그인이 필요합니다.' }, { status: 401 });
    const key = randomBytes(32).toString('hex');
    const { error } = await user.db.from('ship_monitors').insert({
      key_hash: `\\x${createHash('sha256').update(key).digest('hex')}`,
      created_by: user.id,
      created_by_name: user.name,
    });
    if (error) throw error;
    return NextResponse.json({ success: true, key }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[ship-monitor/connect]', (error as Error)?.message || error);
    return NextResponse.json({ success: false, error: 'PC를 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.' }, { status: 500 });
  }
}
