'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { isApiError } from '@/lib/api';
import { estimateQuote, type QuoteEstimate } from '../api/quotes-api';
import type { QuoteSheet } from '../api/quote-sheet-api';
import {
  estimateBody,
  type ConditionDraft,
  type ConditionEstimate,
} from '../utils/condition-change';
import { ESTIMATE_DELAY_MS } from './use-estimate-preview';

/**
 * 이 견적을 더는 바꿀 수 없는 까닭. 조건을 다시 바꿔도 부르지 않는다
 * - expired: 유효기간이 지남(410 QUOTE_EXPIRED). 새 견적을 받게 한다
 * - notEditable: 그사이 견적 상태가 바뀜(409 QUOTE_NOT_EDITABLE, 검토 · 주문 등). 견적서를 다시 불러오게 한다
 */
export type ConditionLock = 'expired' | 'notEditable';

export type ConditionEstimateState = ConditionEstimate & {
  /** 더는 바꿀 수 없으면 그 까닭 */
  locked: ConditionLock | null;
  retry: () => void;
};

function lockOf(error: unknown): ConditionLock | null {
  if (isApiError(error, 'QUOTE_EXPIRED')) return 'expired';
  if (isApiError(error, 'QUOTE_NOT_EDITABLE')) return 'notEditable';
  return null;
}

/**
 * 05-2 조건 바꾸기의 금액 다시 계산 (F2-06). 조건을 바꾸면 잠시 뒤(0.5초 모아 한 번) 미리보기(estimate)를 부른다. 저장하지 않는다.
 * 바꾼 품목이 없으면 부르지 않고 견적서 금액을 그대로 쓴다. 받은 결과는 마지막 하나만 두어, 앞 조건으로 돌아오면 다시 부른다.
 * 확정된 견적서는 분석이 끝난 품목만 있어 02처럼 분석 상태를 기다리지 않는다
 */
export function useConditionEstimate(
  quote: QuoteSheet,
  draft: ConditionDraft,
  /** 대화상자가 열려 있음. 닫히면 기다리던 미리보기를 끊고 더 부르지 않는다(호출 한도) */
  enabled = true,
  /** 바꿔 본 희망 수령일. 견적서 값과 다르면 품목을 바꾸지 않았어도 다시 계산한다(검토 대상 · 납기 판정이 바뀐다) */
  dueDate: string | null = quote.requestedDueDate,
): ConditionEstimateState {
  const body = estimateBody(quote, draft, dueDate);
  const changed = body.items.length > 0 || 'requestedDueDate' in body;
  const key = enabled && changed ? JSON.stringify(body) : null;
  const [last, setLast] = useState<{
    key: string;
    estimate: QuoteEstimate;
  } | null>(null);
  // 계산하지 못한 조건 (다시 계산하기를 누르면 지운다)
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [locked, setLocked] = useState<ConditionLock | null>(null);
  // 다시 계산하기마다 올린다
  const [attempt, setAttempt] = useState(0);
  // 결과를 받은 조건. effect가 다시 돌아도(Next Activity) 같은 조건이면 다시 부르지 않는다
  const settledKey = useRef<string | null>(null);

  // 부를 때의 조건을 보낸다. 조건이 바뀌면 effect가 다시 돌며 앞 타이머 · 요청을 끊으므로 key와 어긋나지 않는다
  const send = useEffectEvent((signal: AbortSignal) =>
    estimateQuote(quote.quoteNo, body, signal),
  );

  useEffect(() => {
    if (!key || locked || settledKey.current === key) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      send(controller.signal).then(
        (estimate) => {
          if (controller.signal.aborted) return;
          settledKey.current = key;
          setLast({ key, estimate });
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          setLocked(lockOf(error));
          setFailedKey(key);
        },
      );
    }, ESTIMATE_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, attempt, locked]);

  const current = key !== null && last?.key === key;
  const failed =
    locked !== null || (key !== null && !current && failedKey === key);

  return {
    estimate: last?.estimate ?? null,
    current,
    pending: key !== null && !current && !failed,
    failed,
    locked,
    retry: () => {
      setFailedKey(null);
      setAttempt((count) => count + 1);
    },
  };
}
