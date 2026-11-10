import type { OrderSummary } from '@/features/orders/api/order-list-api';
import { formatKstDate } from '@/lib/format';

/**
 * 08 주문 목록의 품목 (와이어프레임 08 `bracket_v3.stl 외 2건 · 17개`).
 * 파일 이름은 칸 폭에 맞춰 가운데를 줄이고(docs/ui-rules.md 4.2) 나머지(`외 2건 · 17개`)는 늘 보이게 나눠 준다.
 * 파일 이름이 없으면(서버가 null을 줄 때) 품목 수로 쓴다.
 * 건수 · 수량이 빠져 오면 그 부분만 빼고 보인다(줄 전체가 깨지지 않게, S15P31D110-310)
 */
export function orderItemsSummary({
  firstFileName,
  itemsCount,
  totalQuantity,
}: Pick<OrderSummary, 'firstFileName' | 'itemsCount' | 'totalQuantity'>): {
  fileName: string | null;
  rest: string;
} {
  const quantity = Number.isFinite(totalQuantity)
    ? `${totalQuantity.toLocaleString('ko-KR')}개`
    : null;
  const count = Number.isFinite(itemsCount) ? itemsCount : null;
  if (!firstFileName) {
    const items = count === null ? '품목' : `품목 ${count}건`;
    return {
      fileName: null,
      rest: quantity ? `${items} · ${quantity}` : items,
    };
  }
  const others = count !== null && count > 1 ? ` 외 ${count - 1}건` : '';
  return {
    fileName: firstFileName,
    rest: quantity ? `${others} · ${quantity}` : others,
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
