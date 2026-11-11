/**
 * 고객 화면의 날짜 · 시각 꼴 (S15P31D110-326). 납기 · 유효기간 · 진행 타임라인은 모두 이 꼴로 쓴다.
 * - 날짜: '11월 12일 (목)'
 * - 마감: '11월 23일 (월) 09:00' (한국 시간)
 * - 시각: '11월 2일 12:10' (한국 시간)
 * - 영업일은 날짜 뒤에 '· 6영업일'로 붙인다(formatBusinessDays)
 * 납기 · 유효기간 · 진행 기록은 모두 몇 주 안의 날짜라 연도를 쓰지 않는다(이 기기 시각에 따라 글이 바뀌지 않게).
 * 목록 표의 날짜 칸(생성일 · 주문일)은 줄을 맞춰 읽도록 숫자 꼴(formatKstDate)을 그대로 쓴다. 운영자 화면도 숫자 꼴 그대로다
 */

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

type DateParts = { month: number; day: number; weekday: number };

// 'YYYY-MM-DD'를 달력 날짜로 읽는다(시간대 없이). 꼴이 아니거나 없는 날이면 null
function calendarDate(date: string): DateParts | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const at = new Date(Date.UTC(year, month - 1, day));
  if (at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day) return null;
  return { month, day, weekday: at.getUTCDay() };
}

// 일시(ISO)를 한국 시간의 날짜 · 시 · 분으로 읽는다. 읽을 수 없으면 null
function kstParts(iso: string) {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const kst = new Date(ms + KST_OFFSET_MS);
  return {
    month: kst.getUTCMonth() + 1,
    day: kst.getUTCDate(),
    weekday: kst.getUTCDay(),
    time: `${pad(kst.getUTCHours())}:${pad(kst.getUTCMinutes())}`,
  };
}

function pad(value: number) {
  return String(value).padStart(2, '0');
}

const monthDay = ({ month, day }: Pick<DateParts, 'month' | 'day'>) =>
  `${month}월 ${day}일`;

/** API 날짜 '2026-11-12' → '11월 12일 (목)'. 날짜 꼴이 아니면 받은 값 그대로 */
export function formatDate(date: string) {
  const parts = calendarDate(date);
  if (!parts) return date;
  return `${monthDay(parts)} (${WEEKDAYS[parts.weekday]})`;
}

/** 6 → '6영업일' */
export function formatBusinessDays(days: number) {
  return `${days}영업일`;
}

/** API 일시(UTC ISO) → 한국 시간 '11월 2일 12:10'. 읽을 수 없으면 받은 값 그대로 */
export function formatKstShortDateTime(iso: string) {
  const parts = kstParts(iso);
  if (!parts) return iso;
  return `${monthDay(parts)} ${parts.time}`;
}

/** 마감(UTC ISO) → 한국 시간 '11월 23일 (월) 09:00'. 유효기간 · 회신 기한처럼 요일이 쓸모 있는 마감에 쓴다 */
export function formatKstDeadline(iso: string) {
  const parts = kstParts(iso);
  if (!parts) return iso;
  return `${monthDay(parts)} (${WEEKDAYS[parts.weekday]}) ${parts.time}`;
}
