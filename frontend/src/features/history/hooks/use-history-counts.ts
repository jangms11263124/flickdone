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
  /** 지금 탭의 건수가 바뀌었을 때(견적 버리기) 늘린다. 조건을 건 목록이면 건수를 다시 부른다 */
  refreshKey?: number;
};

/**
 * 탭 옆 건수 (와이어프레임 08 `주문 (3)` · `견적 (4)`). 조건 없는 전체 건수다.
 * 지금 탭이 조건 없는 목록이면 그 목록의 total을 쓰고, 다른 탭과 조건을 건 지금 탭만 size=1로 한 번 부른다.
 * refreshKey가 바뀌면 조건을 건 지금 탭만 다시 부른다(조건 없는 목록은 다시 받은 total이 맞춘다). 모르는 탭은 건수 없이 보인다
 */
export function useHistoryCounts({
  current,
  filtered,
  listTotal,
  refreshKey = 0,
}: UseHistoryCountsOptions): HistoryCounts {
  const [counts, setCounts] = useState<HistoryCounts>({});
  // 조건 없는 목록의 total을 기억해 페이지를 옮기거나 조건을 걸어도 다시 부르지 않는다
  if (listTotal !== undefined && counts[current] !== listTotal) {
    setCounts({ ...counts, [current]: listTotal });
  }
  // 지금 탭은 조건을 걸었을 때만 따로 부른다. 조건이 없으면 목록이 total을 준다
  const needs = (tab: HistoryTabKey) =>
    tab === current
      ? filtered && (counts[tab] === undefined || refreshKey > 0)
      : counts[tab] === undefined;
  const version = (tab: HistoryTabKey) =>
    tab === current && filtered ? refreshKey : 0;

  useTotal('orders', needs('orders'), version('orders'), setCounts);
  useTotal('quotes', needs('quotes'), version('quotes'), setCounts);
  return counts;
}

// 탭 하나의 전체 건수를 부른다(version이 바뀌면 다시). 실패하면 그 탭은 그대로 두고 다시 부르지 않는다
function useTotal(
  tab: HistoryTabKey,
  enabled: boolean,
  version: number,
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
  }, [tab, enabled, version, setCounts]);
}
