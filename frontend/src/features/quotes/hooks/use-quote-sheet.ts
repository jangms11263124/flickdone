'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { isApiError } from '@/lib/api';
import {
  fetchCatalogNames,
  fetchQuoteSheet,
  type CatalogNames,
  type QuoteSheet,
} from '../api/quote-sheet-api';

export type QuoteSheetState =
  | { status: 'loading' }
  /** 문구는 QuoteLoadError가 정한다(02 · 05 · 05-3 같은 문구) */
  | { status: 'error'; notFound: boolean }
  /** 아직 견적을 받지 않음 → 제작 조건(02)으로 보낸다 */
  | { status: 'draft' }
  /**
   * names가 null이면 재질 · 후공정 이름을 못 불러와 code로 보인다.
   * liveFrom: 변경 신호로 다시 읽어 견적 상태가 바뀌었으면 바뀌기 전 상태 (검토 결과 · 만료를 알린다)
   */
  | {
      status: 'ready';
      quote: QuoteSheet;
      names: CatalogNames | null;
      liveFrom?: QuoteSheet['status'];
    };

export type RefreshOptions = {
  /** 받은 견적을 화면에 쓸지 고른다. false면 버린다(05-3은 같은 차수에서 DFM 설명이 바뀐 때만 받는다) */
  accept?: (next: QuoteSheet) => boolean;
  /** 받아들이기로 한 응답으로 화면을 바꾸기 바로 앞에 부른다(읽던 위치 기억). 버린 응답에는 부르지 않는다 */
  beforeApply?: (next: QuoteSheet) => void;
};

// setTimeout이 기다릴 수 있는 최대 시간(약 24.8일). 유효기간은 14일이라 넉넉하다
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

function loadError(error: unknown) {
  // 남의 견적도 404 (docs/api.md 11장). 403은 권한 · 요청 문제라 다시 시도를 둔다.
  // 비회원 세션 쿠키가 없으면(다른 브라우저 · 만료) 이 견적에 닿을 수 없는 것이라 없는 견적과 같게 본다
  const notFound =
    isApiError(error, 'NOT_FOUND') ||
    isApiError(error, 'GUEST_SESSION_REQUIRED');
  return { status: 'error' as const, notFound };
}

/** 05 견적서 (GET /quotes/{quoteNo}). 재질 · 후공정 이름은 같이 불러오고, 실패해도 견적서는 보인다 */
export function useQuoteSheet(quoteNo: string) {
  const [state, setState] = useState<QuoteSheetState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  // 화면 값을 바꾼 차례. 조용히 다시 읽는 동안 다시 불러오기 · 받은 견적서로 바꾸기가 끼면 늦게 온 응답을 버린다
  const version = useRef(0);
  // 조용히 다시 읽는 요청. 화면을 떠나면 끊는다
  const refreshing = useRef<AbortController | null>(null);
  useEffect(() => () => refreshing.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      fetchQuoteSheet(quoteNo, controller.signal),
      fetchCatalogNames(controller.signal).catch(() => null),
    ])
      .then(([quote, names]) => {
        if (controller.signal.aborted) return;
        version.current += 1;
        setState(
          quote ? { status: 'ready', quote, names } : { status: 'draft' },
        );
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setState(loadError(error));
      });
    return () => controller.abort();
  }, [quoteNo, attempt]);

  const reload = useCallback(() => {
    version.current += 1;
    setState({ status: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  /** 받은 견적서로 바로 바꾼다 (조건 바꾸기로 받은 다음 차수). 재질 · 후공정 이름은 그대로 쓴다 */
  const replace = useCallback((quote: QuoteSheet) => {
    version.current += 1;
    setState((current) =>
      current.status === 'ready'
        ? { status: 'ready', quote, names: current.names }
        : current,
    );
  }, []);

  /**
   * 변경 신호를 받아 조용히 다시 읽는다(불러오는 중으로 바꾸지 않는다). 상태가 바뀌었으면 liveFrom에 그 전 상태를 남긴다.
   * 실패하면 보이던 견적서를 그대로 둔다(신호는 다시 읽기를 앞당길 뿐이다). 그사이 화면 값이 바뀌었으면 응답을 버린다.
   * accept가 false를 돌려주면 받은 견적을 버린다. beforeApply는 받아들이기로 한 응답으로 화면을 바꾸기 바로 앞에 부른다.
   * 받아들인 견적 상태를 돌려준다(버렸으면 null)
   */
  const refresh = useCallback(
    async ({ accept, beforeApply }: RefreshOptions = {}): Promise<
      QuoteSheet['status'] | null
    > => {
      const startedAt = version.current;
      refreshing.current?.abort();
      const controller = new AbortController();
      refreshing.current = controller;
      const quote = await fetchQuoteSheet(quoteNo, controller.signal).catch(
        () => null,
      );
      if (!quote || controller.signal.aborted || startedAt !== version.current)
        return null;
      if (accept && !accept(quote)) return null;
      version.current += 1;
      beforeApply?.(quote);
      setState((current) =>
        current.status === 'ready'
          ? {
              ...current,
              quote,
              liveFrom:
                current.quote.status === quote.status
                  ? current.liveFrom
                  : current.quote.status,
            }
          : current,
      );
      return quote.status;
    },
    [quoteNo],
  );

  return { state, reload, replace, refresh };
}

/**
 * 화면을 연 채 iso 시각(유효기간)이 지나면 true가 된다.
 * 지난 시각을 함께 기억해, 새 시각을 받으면(조건 바꾸기로 받은 다음 차수의 새 유효기간) 다시 false에서 센다
 */
export function useTimePassed(iso: string | null) {
  const [passedIso, setPassedIso] = useState<string | null>(null);

  useEffect(() => {
    if (iso === null) return;
    const at = Date.parse(iso);
    if (Number.isNaN(at)) return;
    const delay = Math.max(0, at - Date.now());
    if (delay > MAX_TIMEOUT_MS) return;
    const timer = setTimeout(() => setPassedIso(iso), delay);
    return () => clearTimeout(timer);
  }, [iso]);

  return iso !== null && passedIso === iso;
}
