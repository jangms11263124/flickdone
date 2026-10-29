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
