const HOUR = 3600000;
const DAY = 24 * HOUR;
const KST = 9 * HOUR;

/** KST 평일 영업시간만 센다. 공휴일 제외·점심 미차감은 2026-10-26 협의. */
export function reviewReplyAt(
  now: Date,
  hours: number,
  holidays: readonly string[],
  startHour = 9,
  endHour = 18,
): Date {
  if (
    !Number.isFinite(hours) ||
    hours <= 0 ||
    hours > 24 * 36600 ||
    !Number.isInteger(startHour) ||
    !Number.isInteger(endHour) ||
    startHour < 0 ||
    endHour > 24 ||
    startHour >= endHour
  )
    throw new Error('검토 회신 영업시간 설정이 올바르지 않습니다');
  const excluded = new Set(holidays);
  let cursor = now.getTime() + KST;
  let remaining = hours * HOUR;
  while (remaining > 0) {
    const day = Math.floor(cursor / DAY) * DAY;
    const date = new Date(cursor);
    if (
      [0, 6].includes(date.getUTCDay()) ||
      excluded.has(date.toISOString().slice(0, 10))
    ) {
      cursor = day + DAY;
      continue;
    }
    cursor = Math.max(cursor, day + startHour * HOUR);
    const available = day + endHour * HOUR - cursor;
    if (available <= 0) {
      cursor = day + DAY;
      continue;
    }
    const consumed = Math.min(available, remaining);
    cursor += consumed;
    remaining -= consumed;
  }
  return new Date(cursor - KST);
}
