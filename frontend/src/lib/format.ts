/**
 * 금액·수량 문구. 화면은 금액을 이 함수(또는 <Money>)로만 만든다 (docs/library-comparison.md 화면 표시 규칙).
 * 데이터는 정수 + currency로 두고, 영문 지원(P2) 때 여기만 바꾼다
 */
const NUMBER = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });

/** API 응답의 currency 값 (정의서 9.2: 지금은 원화만) */
export type Currency = 'KRW';

// ₩·KRW 표기는 쓰지 않는다
const CURRENCY_UNIT: Record<Currency, string> = { KRW: '원' };

// 반올림하면 0이 되는 음수(-0, -0.4)를 Intl이 '-0'으로 쓰지 않게 한다
function formatNumber(value: number) {
  return NUMBER.format(Math.abs(value) < 0.5 ? 0 : value);
}

/** 84000 → '84,000원'. 모르는 통화는 코드를 붙인다('1,000 USD') */
export function formatMoney(amount: number, currency: Currency = 'KRW') {
  const unit = Object.hasOwn(CURRENCY_UNIT, currency)
    ? CURRENCY_UNIT[currency]
    : ` ${currency}`;
  return `${formatNumber(amount)}${unit}`;
}

/** 1200 → '1,200개' */
export function formatQuantity(quantity: number) {
  return `${formatNumber(quantity)}개`;
}

/** 1200 → '1,200건' (주문 건수) */
export function formatCount(count: number) {
  return `${formatNumber(count)}건`;
}

const KST_DATE_TIME = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

// 한국 시간의 연 · 월 · 일 · 시 · 분. 읽을 수 없는 일시면 null
function kstParts(iso: string): Record<string, string> | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return Object.fromEntries(
    KST_DATE_TIME.formatToParts(date).map(({ type, value }) => [type, value]),
  );
}

/** API 일시(UTC ISO) → 한국 시간 '2026-11-03 14:30'. 읽을 수 없으면 받은 값 그대로 */
export function formatKstDateTime(iso: string) {
  const part = kstParts(iso);
  if (!part) return iso;
  return `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}`;
}

/** API 날짜 '2026-11-08' → '11월 8일'. 날짜 꼴이 아니면 받은 값 그대로 */
export function formatMonthDay(date: string) {
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return date;
  return `${Number(match[1])}월 ${Number(match[2])}일`;
}

/** API 일시(UTC ISO) → 한국 날짜 '2026-11-03'. 읽을 수 없으면 받은 값 그대로 */
export function formatKstDate(iso: string) {
  const part = kstParts(iso);
  if (!part) return iso;
  return `${part.year}-${part.month}-${part.day}`;
}
