import { awaitsDeposit } from '@/components/status/status-display';
import type { OrderSummary } from '@/features/orders/api/order-list-api';
import { formatKstDate, formatMonthDay } from '@/lib/format';
import { isDateText } from './history-url';

/**
 * 08 주문 목록의 품목 (와이어프레임 08 `bracket_v3.stl 외 2건 · 17개`).
 * 파일 이름은 칸 폭에 맞춰 가운데를 줄이고(docs/ui-rules.md 4.2) 나머지(`외 2건 · 17개`)는 늘 보이게 나눠 준다.
 * 파일 이름이 없으면(서버가 null을 줄 때) 품목 수로 쓴다.
 * 건수 · 수량이 빠져 오면 그 부분만 빼고 보인다(줄 전체가 깨지지 않게, S15P31D110-310).
 * detail은 파일 이름 아래 줄에 따로 쓰는 나머지(`외 2건 · 17개` · `3개`). 데스크톱 표는 두 줄로 써서 파일 이름이 칸 폭을 다 쓴다 (S15P31D110-351)
 */
export function orderItemsSummary({
  firstFileName,
  itemsCount,
  totalQuantity,
}: Pick<OrderSummary, 'firstFileName' | 'itemsCount' | 'totalQuantity'>): {
  fileName: string | null;
  rest: string;
  detail: string;
} {
  const quantity = Number.isFinite(totalQuantity)
    ? `${totalQuantity.toLocaleString('ko-KR')}개`
    : null;
  const count = Number.isFinite(itemsCount) ? itemsCount : null;
  if (!firstFileName) {
    const items = count === null ? '품목' : `품목 ${count}건`;
    const rest = quantity ? `${items} · ${quantity}` : items;
    return { fileName: null, rest, detail: rest };
  }
  const others = count !== null && count > 1 ? `외 ${count - 1}건` : '';
  return {
    fileName: firstFileName,
    rest: [others && ` ${others}`, quantity && ` · ${quantity}`].join(''),
    detail: [others, quantity].filter(Boolean).join(' · '),
  };
}

export type OrderDue =
  /** 예상 납기(한국 날짜) */
  | { kind: 'expected'; date: string }
  /** 출고한 날(한국 날짜) */
  | { kind: 'shipped'; date: string };

/**
 * 08 주문 목록의 예상 납기 칸. 출고한 주문은 출고일, 그 밖은 서버의 예상 납기(취소 · 반려는 null이라 빈 칸).
 * 서버는 출고하면 expectedDueDate를 비우고 shippedAt을 준다 (docs/api.md `GET /orders`)
 */
export function orderDue({
  expectedDueDate,
  shippedAt,
}: Pick<OrderSummary, 'expectedDueDate' | 'shippedAt'>): OrderDue | null {
  if (shippedAt) return { kind: 'shipped', date: formatKstDate(shippedAt) };
  if (expectedDueDate) return { kind: 'expected', date: expectedDueDate };
  return null;
}

/**
 * 입금 기한 (GET /orders의 paymentDueDate · paymentOverdue, S15P31D110-336).
 * 생성 타입(api-schema.ts)을 다시 만들기 전이라 이 두 칸만 여기서 더해 읽는다 (docs/api.md 입금 기한)
 */
type PaymentDueFields = {
  paymentDueDate?: string | null;
  paymentOverdue?: boolean;
};

export type PaymentDue = {
  /** 기한 날짜 '11월 13일' */
  date: string;
  /** 기한이 지났는지(기한 당일은 지나지 않음, 서버가 판단) */
  overdue: boolean;
};

/**
 * 입금 대기 주문(상태 칩 '입금 대기'와 같은 판단)의 입금 기한. 입금 전이 아니거나 기한이 없으면(옛 서버 · 날짜가 아님) null.
 * 지나도 표시만 한다(자동 취소 없음) (S15P31D110-351)
 */
export function orderPaymentDue(
  order: Pick<OrderSummary, 'status' | 'paymentStatus'> & PaymentDueFields,
): PaymentDue | null {
  if (!awaitsDeposit(order.status, order.paymentStatus)) return null;
  const { paymentDueDate, paymentOverdue } = order;
  if (!paymentDueDate || !isDateText(paymentDueDate)) return null;
  return {
    date: formatMonthDay(paymentDueDate),
    overdue: paymentOverdue === true,
  };
}
