'use client';

// 배 모니터링: 현장 PC가 보낸 현재 값을 PC의 배 그림과 같은 배치로 보여 주고, 알람을 확인합니다.
// 휴대폰을 세워 들면 화면 전체를 90도 돌려 그립니다. (아이폰은 웹에서 화면 방향을 바꿀 수 없음)
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Bell, BellOff, X } from 'lucide-react';
import PushNotificationButton, { needsHomeScreen } from '@/components/PushNotificationButton';
import { OFFLINE_SECONDS, type Monitor, type MonitorAlarm, type MonitorResponse, type MonitorTank } from '@/lib/shipMonitor';

const POLL_MS = 15_000;

// 그림의 좌표와 색. PC 프로그램(Ship.cs)과 같습니다. 오른쪽이 뱃머리이고 TK1이 오른쪽입니다.
const LEFT = [1394, 1061, 732, 432];
const RIGHT = [1610, 1363, 1033, 703];
const COFFERDAM = [1623.5, 1380.5, 1048.5, 717, 416.5];
const ROWS: [string, number][] = [['T/D', 212], ['TOP', 276], ['Mid', 323], ['BTM', 370]];
const C = { back: '#B4C1CB', tank: '#B9D5E7', box: '#F5F8FA', panel: '#E8EDF1', edge: '#35597A', title: '#1F4E7A', ink: '#101820', dim: '#394753', linked: '#E2F0D6', off: '#C8D0D7' };

const num = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(1) : '-');
const clock = (iso: string | null | undefined, options: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' }) =>
  iso && !Number.isNaN(Date.parse(iso)) ? new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hourCycle: 'h23', ...options }).format(new Date(iso)) : '-';
const dayClock = (iso: string) => clock(iso, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const ago = (seconds: number) => (seconds < 60 ? `${seconds}초` : seconds < 3600 ? `${Math.floor(seconds / 60)}분` : `${Math.floor(seconds / 3600)}시간`);

const rowsOf = (tank?: MonitorTank): [string, number | null | undefined][] => [['IBS', tank?.ibs], ['IS', tank?.is], ['IBS-IS', tank?.diff]];
// 알람 상태: 0 정상, 1 확인한 이상, 2 새 이상
const tone = (state?: number) => (state === 2 ? 'bg-red-600 text-white ship-alarm-new' : state ? 'bg-red-600 text-white' : '');

function Drawing({ monitor, stale, onPick }: { monitor: Monitor; stale: boolean; onPick: (tank: number) => void }) {
  const { spots = [] } = monitor.data || {};
  const spot = (id: string) => spots.find((s) => s.id === id);
  return (
    <svg viewBox="0 0 1954 508" className="ship-drawing min-h-0 w-full flex-1" style={{ opacity: stale ? 0.45 : 1 }} fontSize={28} fill={C.ink} role="img" aria-label={`${monitor.ship_no} 호선 현재 값`}>
      <image href="/ship-monitor.webp" width={1954} height={508} />
      {LEFT.map((x, i) => <rect key={i} x={x + 3} y={206} width={RIGHT[i] - x - 7} height={246} fill={C.tank} />)}

      {COFFERDAM.map((x, i) => {
        const s = spot(`CD${i + 1}`);
        return (
          <g key={i} textAnchor="middle">
            <line x1={x} x2={x} y1={118} y2={200} stroke={C.edge} strokeWidth={2.5} />
            <rect x={x - 88} y={6} width={176} height={112} rx={14} fill={s?.warn ? 'orange' : s ? C.box : C.off} stroke={C.edge} strokeWidth={2.5} />
            <text x={x} y={35} fontWeight={700} fill={C.title}>CD{i + 1}</text>
            <text x={x} y={68} fontWeight={700}>{s?.sensor || '-'}</text>
            <text x={x} y={104} fontSize={32}>{s?.sensor ? `${num(s.temp)}℃` : ''}</text>
          </g>
        );
      })}

      {LEFT.map((x, i) => {
        const width = RIGHT[i] - x - 6;
        return (
          <g key={i} onClick={() => onPick(i + 1)} className="cursor-pointer">
            <rect x={x} y={206} width={width} height={246} fill="transparent" />
            {ROWS.map(([name, y]) => {
              const s = spot(`TK${i + 1}.${name}`);
              if (!s) return null;
              return (
                <g key={name}>
                  <rect x={x + 3} y={y} width={width} height={43} rx={9} fill={s.warn ? 'orange' : s.linked ? C.linked : C.box} stroke={C.edge} strokeWidth={2} />
                  <text x={x + 9} y={y + 31} fontWeight={700} fill={C.title}>{name}</text>
                  <text x={x + 72} y={y + 31} fontWeight={700} fontSize={s.linked ? 24 : 28}>{s.linked ? 'TK2' : s.sensor}</text>
                  <text x={x + width - 5} y={y + 31} textAnchor="end">{s.sensor ? `${num(s.temp)}℃` : '-'}</text>
                </g>
              );
            })}
            <text x={x + width / 2} y={445} textAnchor="middle" fontSize={30} fontWeight={700}>TK{i + 1}</text>
          </g>
        );
      })}

      <g textAnchor="middle">
        <text x={1836} y={52} fontSize={34} fill={C.dim}>호선</text>
        <text x={1836} y={138} fontSize={94} fontWeight={800} fill={C.title}>{monitor.ship_no}</text>
      </g>
    </svg>
  );
}

// 압력값. 그림 안에 넣으면 휴대폰에서 글자가 너무 작아져, 화면 크기에 맞춰 따로 키웁니다.
function Panels({ monitor, stale, onPick }: { monitor: Monitor; stale: boolean; onPick: (tank: number) => void }) {
  const { tanks = [], ap, measured } = monitor.data || {};
  const box = 'flex min-w-0 flex-col justify-around overflow-hidden rounded-lg border border-[#808080] bg-[#E8EDF1] text-left';
  return (
    <div className="ship-panels grid shrink-0 grid-cols-[0.85fr_repeat(4,minmax(0,1fr))] gap-1" style={{ opacity: stale ? 0.45 : 1 }}>
      <div className={`${box} px-1.5`}>
        <p className="ship-label flex flex-wrap items-baseline justify-between gap-x-1">대기압 <b className="ship-value">{num(ap)}</b></p>
        <p className="ship-label flex flex-wrap items-baseline justify-between gap-x-1">측정 <b className="ship-label">{clock(measured, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</b></p>
        <p className="ship-label">자동 입력 {monitor.running ? '켜짐' : '꺼짐'}</p>
      </div>
      {[4, 3, 2, 1].map((n) => {
        const tank = tanks.find((t) => t.tank === n);
        const alarm = tank?.alarm || [];
        return (
          <button key={n} type="button" onClick={() => onPick(n)} aria-label={`TK${n} 크게 보기`} className={box}>
            <span className={`ship-label block w-full truncate px-1 tracking-[-0.03em] ${tone(alarm[0])}`}><b>TK{n}</b> {tank?.kind || ''}</span>
            {rowsOf(tank).map(([name, value], k) => (
              <span key={name} className={`flex w-full items-baseline justify-between px-1.5 ${tone(alarm[k + 1])}`}>
                <span className="ship-label">{name}</span><b className="ship-value">{num(value)}</b>
              </span>
            ))}
          </button>
        );
      })}
    </div>
  );
}

// 탱크 하나를 크게 보기: 압력, 탱크 온도, 앞뒤 코퍼댐 온도
function TankDetail({ monitor, tank: n, band, onClose }: { monitor: Monitor; tank: number; band: boolean; onClose: () => void }) {
  const { tanks = [], spots = [] } = monitor.data || {};
  const tank = tanks.find((t) => t.tank === n);
  const alarm = tank?.alarm || [];
  const temps = [...ROWS.map(([name]) => [name, `TK${n}.${name}`]), [`CD${n}`, `CD${n}`], [`CD${n + 1}`, `CD${n + 1}`]]
    .map(([name, id]) => ({ name, spot: spots.find((x) => x.id === id) })).filter((x) => x.spot);
  return (
    <section role="dialog" aria-label={`TK${n} 크게 보기`} onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }} className={`absolute inset-0 z-10 flex flex-col bg-white ${band ? 'pb-20' : ''}`}>
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-[#E2E5E9] px-3">
        <h2 className={`rounded-lg px-2 py-1 text-base font-bold ${tone(alarm[0])}`}>{monitor.ship_no} TK{n} {tank?.kind || ''}</h2>
        <button type="button" autoFocus onClick={onClose} aria-label="닫기" className="flex h-11 w-11 items-center justify-center"><X className="h-5 w-5" /></button>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-2 gap-4 overflow-y-auto p-3">
        <div className="flex flex-col justify-around gap-1">
          {rowsOf(tank).map(([name, value], k) => (
            <p key={name} className={`flex items-baseline justify-between rounded-lg px-3 py-1 ${tone(alarm[k + 1])}`}><span className="text-lg font-semibold">{name}</span><b className="text-4xl">{num(value)}</b></p>
          ))}
        </div>
        <div className="flex flex-col justify-around border-l border-[#E2E5E9] pl-4">
          {temps.length === 0 && <p className="text-center text-sm">온도 값이 없습니다.</p>}
          {temps.map(({ name, spot }) => (
            <p key={name} className={`flex items-baseline gap-3 rounded px-2 text-lg ${spot!.warn ? 'bg-[orange]' : ''}`}>
              <b className="w-12 text-[#1F4E7A]">{name}</b><span className="flex-1 text-base">{spot!.linked ? 'TK2' : spot!.sensor || '-'}</span><b>{spot!.sensor ? `${num(spot!.temp)}℃` : '-'}</b>
            </p>
          ))}
        </div>
      </div>
    </section>
  );
}

const names = (monitor: Monitor, crew: boolean) =>
  monitor.viewers.filter((v) => v.crew === crew).map((v) => `${v.name}${v.push ? '' : '(알림 미등록)'}`).join(', ') || '없음';

// 내가 확인할 알람이 있거나, 켜져 있는데 값이 끊긴 배
const alarming = (m: Monitor) => m.alarms.some((a) => a.mine) || (m.running && (m.age ?? Infinity) > OFFLINE_SECONDS);

const KIND: Record<MonitorAlarm['kind'], string> = { pc: '알람', offline: '연결 끊김', stop: '안내' };

export default function ShipMonitor() {
  const router = useRouter();
  const [data, setData] = useState<MonitorResponse | null>(null);
  const [picked, setPicked] = useState('');
  const [trouble, setTrouble] = useState('');
  const [receivedAt, setReceivedAt] = useState(0);
  const [now, setNow] = useState(0);
  const [listOpen, setListOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [endpoint, setEndpoint] = useState<string | null | undefined>(undefined);
  const [tankOpen, setTankOpen] = useState(0);
  const [homeScreen, setHomeScreen] = useState(false);
  const strip = useRef<HTMLDivElement>(null);
  const latest = useRef(0);
  const resting = useRef(false);   // 볼 수 있는 배가 없으면(근무가 끝나면) 서버를 계속 부르지 않습니다.

  const load = useCallback(async () => {
    const turn = ++latest.current;
    try {
      const response = await fetch('/api/ship-monitor', { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(12_000) });
      if (response.status === 401) {
        sessionStorage.setItem('afterLogin', window.location.pathname + window.location.search);
        router.replace('/login');
        return;
      }
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      if (turn !== latest.current) return;   // 늦게 도착한 이전 응답
      setData(body);
      resting.current = !body.isAdmin && body.monitors.length === 0;
      setReceivedAt(Date.now());
      setTrouble('');
    } catch {
      if (turn === latest.current) setTrouble('값을 불러오지 못했습니다. 인터넷 연결을 확인해 주세요.');
    }
    // 알림을 켠 뒤에도 등록 상태가 맞게 보이도록 함께 확인합니다.
    const registration = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
    const subscription = await registration?.pushManager?.getSubscription();
    setEndpoint(subscription?.endpoint ?? null);
  }, [router]);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('id');
    const start = setTimeout(() => { setHomeScreen(needsHomeScreen()); if (id) setPicked(id); void load(); }, 0);
    const poll = setInterval(() => { if (document.visibilityState === 'visible' && !resting.current) void load(); }, POLL_MS);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const wake = () => { if (document.visibilityState === 'visible') void load(); };
    document.addEventListener('visibilitychange', wake);
    return () => { clearTimeout(start); clearInterval(poll); clearInterval(tick); document.removeEventListener('visibilitychange', wake); };
  }, [load]);

  const post = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const response = await fetch('/api/ship-monitor', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(12_000) });
      const result = await response.json().catch(() => null);
      if (!response.ok) { setTrouble(result?.error || '처리하지 못했습니다. 다시 눌러 주세요.'); return; }
      await load();
    } catch {
      setTrouble('처리하지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요.');
    } finally {
      setBusy(false);
    }
  };

  // 알람이 난 배를 맨 앞에 놓습니다. (단추가 많아도 가려지지 않게)
  const monitors = [...(data?.monitors || [])].sort((a, b) => Number(alarming(b)) - Number(alarming(a)));
  const alarmKey = monitors.filter(alarming).map((m) => m.id).join();
  useEffect(() => { if (alarmKey) strip.current?.scrollTo({ left: 0 }); }, [alarmKey]);
  const monitor = monitors.find((m) => m.id === picked) || monitors.find((m) => m.alarms.some((a) => a.mine)) || monitors[0];
  // 서버가 계산한 경과 시간에, 이 화면이 응답을 받은 뒤 흐른 시간을 더합니다.
  const age = monitor?.age == null ? null : monitor.age + Math.max(0, Math.round((now - receivedAt) / 1000));
  const stale = age === null || age > OFFLINE_SECONDS;
  const mine = monitor?.alarms.filter((a) => a.mine) || [];
  const watching = !!data && !!monitor?.viewers.some((v) => v.id === data.userId);
  const onDuty = !!data && !!monitor?.viewers.some((v) => v.id === data.userId && v.crew);
  const pushReady = !!endpoint && !!data?.endpoints.includes(endpoint);

  return (
    <div className="ship-stage" style={{ background: C.back, color: C.ink }}>
      <style>{`
        .ship-stage { position: fixed; inset: 0; z-index: 50; display: flex; flex-direction: column; overflow: hidden; }
        @media (orientation: portrait) and (max-width: 900px) {
          .ship-stage { inset: auto; top: 0; left: 100vw; width: 100vh; width: 100dvh; height: 100vw; transform: rotate(90deg); transform-origin: 0 0; }
        }
        /* 새 알람: 빨강 바탕 흰 글자와 주황 바탕 검은 글자를 오갑니다. 두 색 모두 글자가 읽힙니다. */
@keyframes ship-blink { 50% { background: #F59E0B; color: #101820; } }
        .ship-alarm-new { animation: ship-blink 1s steps(1) infinite; }
        @media (prefers-reduced-motion: reduce) {
          .ship-alarm-new { animation: none; outline: 3px solid #F59E0B; outline-offset: -3px; }
        }
        .ship-main { container-type: size; }
        .ship-label { font-size: clamp(12px, 1.9cqw, 20px); line-height: 1.3; }
        .ship-value { font-size: clamp(16px, 2.9cqw, 34px); line-height: 1.2; }
        /* 휴대폰을 눕힌 채 알람 띠까지 나오면 그림이 들어갈 높이가 없어, 압력값만 크게 보입니다. */
        @container (max-height: 190px) {
          .ship-drawing { display: none; }
          .ship-panels { flex: 1; }
          .ship-value { font-size: clamp(16px, min(3.4cqw, 17cqh), 34px); }
        }
      `}</style>

      <header className="flex h-12 shrink-0 items-center gap-2 px-2">
        <button type="button" onClick={() => router.push('/main')} aria-label="메인 화면으로" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg"><ArrowLeft className="h-5 w-5" /></button>
        <div ref={strip} className="flex min-w-0 flex-1 gap-2 overflow-x-auto">
          {monitors.map((m) => {
            const alarm = alarming(m);
            return (
              <button key={m.id} type="button" onClick={() => { setPicked(m.id); setAsking(false); }} aria-pressed={m.id === monitor?.id}
                className={`h-11 shrink-0 rounded-lg px-3 text-sm font-bold ${alarm ? 'bg-red-600 text-white' : m.id === monitor?.id ? 'bg-[#243B5A] text-white' : 'bg-white/70'} ${m.id === monitor?.id ? 'border-2 border-white' : ''}`}>
                {m.ship_no}
              </button>
            );
          })}
        </div>
        {monitor && (
          <span className={`shrink-0 rounded-lg px-2 py-1 text-xs font-bold ${stale ? 'bg-red-600 text-white' : 'bg-white/70'}`}>
            {age === null ? '받은 값 없음' : stale ? `${ago(age)} 동안 값이 오지 않음` : `${ago(age)} 전에 받음`}
          </span>
        )}
        {monitor && data?.isAdmin && (
          <button type="button" role="switch" aria-checked={monitor.alarmOn} aria-label={`${monitor.ship_no} 호선 알람 받기`} disabled={busy}
            onClick={() => post({ action: 'alarm', monitorId: monitor.id, on: !monitor.alarmOn })}
            className={`flex h-11 shrink-0 items-center gap-2 rounded-lg px-3 text-xs font-bold disabled:opacity-60 ${monitor.alarmOn ? 'bg-[#1F4E7A] text-white' : 'bg-white/70'}`}>
            <span className={`flex h-5 w-9 items-center rounded-full p-0.5 ${monitor.alarmOn ? 'justify-end bg-white/40' : 'bg-[#64748B]'}`}><span className="h-4 w-4 rounded-full bg-white" /></span>
            {monitor.alarmOn ? '내 알람 켜짐' : onDuty ? '근무 중에만 알람' : '내 알람 꺼짐'}
          </button>
        )}
        {monitor && (
          <button type="button" onClick={() => setListOpen(true)} className="flex h-11 shrink-0 items-center gap-1 rounded-lg bg-white/70 px-3 text-xs font-bold">
            {watching && !pushReady ? <BellOff className="h-4 w-4 text-red-600" /> : <Bell className="h-4 w-4" />} 알람 기록
          </button>
        )}
      </header>

      {trouble && <p role="alert" className="shrink-0 bg-red-600 px-3 py-1.5 text-center text-xs font-bold text-white">{trouble}</p>}
      {data && watching && endpoint !== undefined && !pushReady && (
        <div className="flex shrink-0 items-center justify-center gap-3 bg-amber-100 px-3 py-1.5 text-xs font-bold text-amber-900 [&_button]:min-h-11">
          {homeScreen
            ? <span>아이폰은 홈 화면에 추가해야 알람이 옵니다. 공유 단추에서 [홈 화면에 추가]를 누르고, 홈 화면에 생긴 [현장관리]로 다시 열어 주세요.</span>
            : <><span>이 휴대폰에는 알람이 오지 않습니다. 알림을 켜 주세요.</span><PushNotificationButton /></>}
        </div>
      )}

      <main className="ship-main min-h-0 flex-1">
        {monitor ? (
          <div className="flex h-full flex-col gap-1 p-1">
            <Drawing monitor={monitor} stale={stale} onPick={setTankOpen} />
            <Panels monitor={monitor} stale={stale} onPick={setTankOpen} />
          </div>
        ) : (
          <div className="flex h-full items-center justify-center px-6 text-center text-sm font-semibold">
            {!data ? (trouble ? '' : '불러오는 중입니다.') : data.isAdmin ? '연결된 배가 없습니다. 현장 PC 프로그램에서 휴대폰 보기를 연결하고 호선을 골라 주세요.' : '지금 볼 수 있는 배가 없습니다. 근무표에 있는 호선의 근무 시간에만 볼 수 있습니다.'}
          </div>
        )}
      </main>

      {monitor && mine.length > 0 && (
        <section role="alert" className={`${tankOpen ? 'relative z-20' : ''} flex shrink-0 items-center gap-3 bg-red-600 px-3 py-2 text-white`}>
          <div className="min-w-0 flex-1 text-sm font-bold">
            <p className="line-clamp-2">{clock(mine[0].started_at)} {mine[0].message}</p>
            {mine.length > 1 && <p className="text-xs font-semibold">확인하지 않은 알람이 {mine.length - 1}건 더 있습니다. 알람 기록에서 볼 수 있습니다.</p>}
          </div>
          <button type="button" disabled={busy} onClick={() => post({ action: 'ack', monitorId: monitor.id, ids: mine.map((a) => a.id) })}
            className="h-12 shrink-0 rounded-xl bg-white px-6 text-base font-extrabold text-red-700 disabled:opacity-60">{busy ? '처리 중' : mine.length > 1 ? `${mine.length}건 확인` : '확인'}</button>
        </section>
      )}

      {monitor && tankOpen > 0 && <TankDetail monitor={monitor} tank={tankOpen} band={mine.length > 0} onClose={() => setTankOpen(0)} />}

      {monitor && listOpen && (
        <section role="dialog" aria-modal="true" aria-label="알람 기록" onKeyDown={(e) => { if (e.key === 'Escape') { setListOpen(false); setAsking(false); } }} className="absolute inset-0 z-10 flex flex-col bg-white">
          <div className="flex h-12 shrink-0 items-center justify-between border-b border-[#E2E5E9] px-3">
            <h2 className="text-sm font-bold">{monitor.ship_no} 알람 기록</h2>
            <button type="button" autoFocus onClick={() => { setListOpen(false); setAsking(false); }} aria-label="닫기" className="flex h-11 w-11 items-center justify-center"><X className="h-5 w-5" /></button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2 text-sm">
            <p className="text-xs leading-5 text-[#475569]">
              지금 근무자: {names(monitor, true)} / 관리자: {names(monitor, false)}
              <br />근무자는 근무표에 따라 바뀌고, 관리자는 배 화면 위쪽의 [내 알람]에서 호선마다 자기 알람을 켜고 끕니다.
            </p>
            {monitor.alarms.length === 0 && <p className="py-6 text-center text-[#64748B]">알람이 없습니다.</p>}
            <ul className="divide-y divide-[#E2E5E9]">
              {monitor.alarms.map((a) => (
                <li key={a.id} className="py-2">
                  <p className="font-semibold"><span className={a.kind === 'stop' ? 'text-[#475569]' : 'text-red-700'}>{KIND[a.kind]}</span> {dayClock(a.started_at)} · {a.message}</p>
                  <p className="text-xs leading-5 text-[#475569]">
                    {[a.ended_at && `${dayClock(a.ended_at)} ${a.kind === 'offline' ? '다시 연결됨' : '끝남'}`,
                      a.pc_acked_at && `${clock(a.pc_acked_at)} 현장에서 확인함`,
                      ...a.acks.map((k) => `${clock(k.at)} ${k.name} 확인`)].filter(Boolean).join(' · ') || (a.kind === 'stop' ? '' : '아직 확인한 사람이 없습니다.')}
                  </p>
                </li>
              ))}
            </ul>
            {data?.isAdmin && (
              <div className="mt-3 border-t border-[#E2E5E9] pt-3 text-xs">
                {asking ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">끊으면 이 배의 값과 알람이 오지 않고, PC에서 다시 연결해야 합니다.</span>
                    <button type="button" disabled={busy} onClick={async () => { await post({ action: 'disconnect', monitorId: monitor.id }); setAsking(false); setListOpen(false); }} className="h-11 rounded-lg bg-red-600 px-4 font-bold text-white disabled:opacity-60">연결 끊기</button>
                    <button type="button" onClick={() => setAsking(false)} className="h-11 rounded-lg border border-[#D6DEE8] px-4 font-bold">취소</button>
                  </div>
                ) : <button type="button" onClick={() => setAsking(true)} className="h-11 rounded-lg border border-[#D6DEE8] px-4 font-bold text-[#475569]">이 PC의 연결 끊기</button>}
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
