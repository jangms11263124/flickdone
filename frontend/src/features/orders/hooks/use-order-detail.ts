'use client';

import {
  fetchCatalogNames,
  type CatalogNames,
} from '@/features/quotes/api/quote-sheet-api';
import { useAsyncResource } from '@/shared/hooks/use-async-resource';
import { fetchOrderDetail, fetchOrderPayments } from '../api/order-detail-api';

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

/** 재질 · 후공정 이름. 실패하면 null이라 화면은 code 그대로 보인다(상세는 막지 않는다) */
export function useCatalogNames() {
  const { state } = useAsyncResource<CatalogNames | null>('catalog', (signal) =>
    fetchCatalogNames(signal).catch(() => null),
  );
  return state.status === 'ready' ? state.data : null;
}
