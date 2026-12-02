'use client';

import {
  fetchCatalogNames,
  type CatalogNames,
} from '@/features/quotes/api/quote-sheet-api';
import { useAsyncResource } from '@/shared/hooks/use-async-resource';
import { fetchOrderDetail, fetchOrderPayments } from '../api/order-detail-api';
import { fetchOrders } from '../api/order-list-api';

/** 주문 상세. refreshToken이 바뀌면 보이던 내용을 둔 채 조용히 다시 받는다 */
export function useOrderDetail(orderNo: string, refreshToken: number) {
  return useAsyncResource(
    orderNo,
    (signal) => fetchOrderDetail(orderNo, signal),
    refreshToken,
  );
}

/** 결제 · 환불 내역. 상세와 따로 받아, 이것만 실패해도 상세는 보인다 */
export function useOrderPayments(orderNo: string, refreshToken: number) {
  return useAsyncResource(
    orderNo,
    (signal) => fetchOrderPayments(orderNo, signal),
    refreshToken,
  );
}

/**
 * 재질 · 후공정 이름. 실패하면 null이라 화면은 code 그대로 보인다(상세는 막지 않는다).
 * 운영 화면(ops)은 재질 관리에 적은 이름 그대로, 고객 화면은 영어 괄호를 뺀 이름
 */
export function useCatalogNames(audience: 'customer' | 'ops' = 'customer') {
  const { state } = useAsyncResource<CatalogNames | null>(
    `catalog-${audience}`,
    (signal) => fetchCatalogNames(signal, audience).catch(() => null),
  );
  return state.status === 'ready' ? state.data : null;
}

/**
 * 예상 납기(KST 날짜 'YYYY-MM-DD'). 주문 상세 응답에는 없고 주문 목록 요약(GET /orders)에만 있어(docs/api.md 7장),
 * 주문번호로 찾아 이 주문 한 건의 값을 읽는다. 쓰지 않을 때(enabled false) · 처음 받기 실패 · 못 찾음 · 값 없음은 null이라 화면은 날짜 없이 말한다.
 * 처음 받는 중이면 undefined. 상세와 같은 때(refreshToken)에 조용히 다시 받고, 다시 받다 실패하면 보이던 날짜를 그대로 둔다
 */
export function useOrderExpectedDue(
  orderNo: string,
  enabled: boolean,
  refreshToken: number,
) {
  const { state } = useAsyncResource<string | null>(
    enabled ? `due:${orderNo}` : 'due:off',
    (signal) =>
      enabled
        ? fetchOrders({ q: orderNo, status: 'ALL', due: 'ALL' }, signal).then(
            (page) =>
              page.items.find((order) => order.orderNo === orderNo)
                ?.expectedDueDate ?? null,
          )
        : Promise.resolve(null),
    refreshToken,
  );
  // 받는 중이면 undefined: 화면이 날짜 없는 문장을 먼저 보였다가 날짜 문장으로 바꾸지 않게 한 줄을 잠깐 비운다
  if (!enabled) return null;
  if (state.status === 'loading') return undefined;
  return state.status === 'ready' ? state.data : null;
}
