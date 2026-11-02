'use client';

import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { fetchOrders } from '@/features/orders/api/order-list-api';
import { fetchQuotes } from '@/features/quotes/api/quote-list-api';

type HistoryTabKey = 'orders' | 'quotes';

/** 탭별 전체 건수. 아직 모르면(불러오기 전 · 실패) 없다 */
export type HistoryCounts = Partial<Record<HistoryTabKey, number>>;

const LOAD_TOTAL: Record<
  HistoryTabKey,
  (signal: AbortSignal) => Promise<{ total: number }>
> = {
  orders: (signal) => fetchOrders({ size: 1 }, signal),
  quotes: (signal) => fetchQuotes({ size: 1 }, signal),
};

type UseHistoryCountsOptions = {
  current: HistoryTabKey;
  /** 지금 탭 목록에 조건이 걸려 있는지. 걸려 있으면 목록의 total이 전체 건수가 아니다 */
  filtered: boolean;
  /** 조건 없는 지금 탭 목록을 받았으면 그 total */
  listTotal: number | undefined;
};

/**
 * 탭 옆 건수 (와이어프레임 08 `주문 (3)` · `견적 (4)`). 조건 없는 전체 건수다.
 * 지금 탭이 조건 없는 목록이면 그 목록의 total을 쓰고, 다른 탭과 조건을 건 지금 탭만 size=1로 한 번 부른다.
 * 모르는 탭은 건수 없이 보인다
 */
export function useHistoryCounts({
  current,
  filtered,
  listTotal,
}: UseHistoryCountsOptions): HistoryCounts {
  const [counts, setCounts] = useState<HistoryCounts>({});
  // 조건 없는 목록의 total을 기억해 페이지를 옮기거나 조건을 걸어도 다시 부르지 않는다
  if (listTotal !== undefined && counts[current] !== listTotal) {
    setCounts({ ...counts, [current]: listTotal });
  }
  // 지금 탭은 조건을 걸었을 때만 따로 부른다. 조건이 없으면 목록이 total을 준다
  const needs = (tab: HistoryTabKey) =>
    counts[tab] === undefined && (tab !== current || filtered);

  useTotal('orders', needs('orders'), setCounts);
  useTotal('quotes', needs('quotes'), setCounts);
  return counts;
}

// 탭 하나의 전체 건수를 한 번 부른다. 실패하면 그 탭은 건수 없이 두고 다시 부르지 않는다
function useTotal(
  tab: HistoryTabKey,
  enabled: boolean,
  setCounts: Dispatch<SetStateAction<HistoryCounts>>,
) {
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    LOAD_TOTAL[tab](controller.signal).then(
      ({ total }) => {
        if (!controller.signal.aborted) {
          setCounts((now) => ({ ...now, [tab]: total }));
        }
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [tab, enabled, setCounts]);
}
