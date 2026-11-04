const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * 접수 후 지난 시간: '1분 미만' · '35분' · '3시간 20분' · '2일 4시간'.
 * 읽을 수 없는 일시면 null. 기기 시계가 앞서 음수가 되어도 '1분 미만'으로 둔다
 */
export function formatWaitTime(createdAt: string, now: number): string | null {
  const created = new Date(createdAt).getTime();
  if (Number.isNaN(created)) return null;
  const elapsed = Math.max(0, now - created);
  if (elapsed < MINUTE) return '1분 미만';
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}분`;
  if (elapsed < DAY) {
    const hours = Math.floor(elapsed / HOUR);
    const minutes = Math.floor((elapsed % HOUR) / MINUTE);
    return minutes ? `${hours}시간 ${minutes}분` : `${hours}시간`;
  }
  const days = Math.floor(elapsed / DAY);
  const hours = Math.floor((elapsed % DAY) / HOUR);
  return hours ? `${days}일 ${hours}시간` : `${days}일`;
}
