'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  fetchOrders,
  type OrderListPage,
} from '@/features/orders/api/order-list-api';
import {
  opsFilterError,
  opsOrderQuery,
  type OpsOrderFilters,
} from '../utils/ops-order-query';

type ListState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; data: OrderListPage };

/** 검색 입력 즉시 이전 요청을 무효화하고 300ms 뒤 현재 조건을 조회한다. */
export function useOpsOrderList(filters: OpsOrderFilters) {
  const key = JSON.stringify(opsOrderQuery(filters));
  const invalid = Boolean(opsFilterError(filters));
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    attempt: number;
    state: ListState;
  }>();
  const active = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  const request = useEffectEvent((signal: AbortSignal) =>
    fetchOrders(opsOrderQuery(filters), signal),
  );

  useEffect(() => {
    if (invalid) return;
    const controller = new AbortController();
    active.current = controller;
    const requestNo = ++sequence.current;
    const timer = setTimeout(() => {
      request(controller.signal).then(
        (data) => {
          if (!controller.signal.aborted && requestNo === sequence.current) {
            setResult({ key, attempt, state: { status: 'ready', data } });
          }
        },
        () => {
          if (!controller.signal.aborted && requestNo === sequence.current) {
            setResult({ key, attempt, state: { status: 'error' } });
          }
        },
      );
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, attempt, invalid]);

  const invalidate = () => {
    ++sequence.current;
    active.current?.abort();
    setResult(undefined);
  };

  const state: ListState =
    result?.key === key && result.attempt === attempt
      ? result.state
      : { status: 'loading' };

  return {
    state,
    invalidate,
    reload: () => {
      invalidate();
      setAttempt((value) => value + 1);
    },
  };
}
