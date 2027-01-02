// 배 모니터링: 현장 PC가 보낸 값과 알람 (서버와 화면이 같이 쓰는 형식)

/** 압력 모니터링 사용 여부. 운영에는 아직 내보내지 않으므로 운영 배포본에서만 false로 둡니다. */
export const SHIP_MONITOR_ENABLED = false;

export type MonitorTank = { tank: number; kind?: string | null; ibs?: number | null; is?: number | null; diff?: number | null; alarm?: number[] };
export type MonitorSpot = { id: string; sensor?: string | null; temp?: number | null; warn?: boolean; linked?: boolean };
export type MonitorData = { measured?: string | null; ap?: number | null; tanks?: MonitorTank[]; spots?: MonitorSpot[] };

export type MonitorAlarm = {
  id: string;
  kind: 'pc' | 'offline' | 'stop';
  message: string;
  started_at: string;
  ended_at: string | null;
  pc_acked_at: string | null;
  acks: { name: string; at: string }[];
  /** 내가 아직 확인하지 않아 알림이 계속 오는 알람 */
  mine: boolean;
};

export type Monitor = {
  id: string;
  ship_no: string;
  running: boolean;
  data: MonitorData | null;
  /** 마지막으로 값을 받은 뒤 지난 시간(초). 휴대폰 시계와 상관없이 서버가 계산합니다. */
  age: number | null;
  /** 알람을 받는 사람: 지금 근무자(crew)와 앱에서 알람을 켠 관리자 */
  viewers: { id: string; name: string; crew: boolean; push: boolean }[];
  /** 관리자인 내가 이 호선의 알람을 켰는지 */
  alarmOn: boolean;
  alarms: MonitorAlarm[];
};

export type MonitorResponse = { isAdmin: boolean; userId: string; endpoints: string[]; monitors: Monitor[] };

/** 이보다 오래 값이 오지 않으면 연결이 끊긴 것으로 봅니다. DB의 ship_monitor_tick과 같은 기준입니다. */
export const OFFLINE_SECONDS = 180;
