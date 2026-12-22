// 로그인은 매일 오전 06:00(한국 시간)까지만 유지됩니다. 서버와 화면이 같은 기준을 씁니다.
const DAY = 24 * 60 * 60 * 1000;
const LOGOUT_UTC_OFFSET = 21 * 60 * 60 * 1000; // 한국 06:00 = UTC 전날 21:00

export function nextLogoutTime(now = Date.now()): number {
  return (Math.floor((now - LOGOUT_UTC_OFFSET) / DAY) + 1) * DAY + LOGOUT_UTC_OFFSET;
}
