'use client';

import { useCallback, useEffect, useState } from 'react';
import { isApiError } from '@/lib/api';
import {
  fetchCatalogNames,
  fetchQuoteSheet,
  type CatalogNames,
  type QuoteSheet,
} from '../api/quote-sheet-api';

export type QuoteSheetState =
  | { status: 'loading' }
  | { status: 'error'; message: string; notFound: boolean }
  /** 아직 견적을 받지 않음 → 제작 조건(02)으로 보낸다 */
  | { status: 'draft' }
  /** names가 null이면 재질 · 후공정 이름을 못 불러와 code로 보인다 */
  | { status: 'ready'; quote: QuoteSheet; names: CatalogNames | null };

// setTimeout이 기다릴 수 있는 최대 시간(약 24.8일). 유효기간은 14일이라 넉넉하다
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

function loadError(error: unknown) {
  // 남의 견적도 404 (docs/api.md 11장). 403은 권한 · 요청 문제라 다시 시도를 둔다.
  // 비회원 세션 쿠키가 없으면(다른 브라우저 · 만료) 이 견적에 닿을 수 없는 것이라 없는 견적과 같게 본다
  const notFound =
    isApiError(error, 'NOT_FOUND') ||
    isApiError(error, 'GUEST_SESSION_REQUIRED');
  return {
    status: 'error' as const,
    notFound,
    message: notFound
      ? '견적을 찾을 수 없어요. 주소를 확인해주세요.'
      : '견적서를 불러오지 못했어요.',
  };
}

/** 05 견적서 (GET /quotes/{quoteNo}). 재질 · 후공정 이름은 같이 불러오고, 실패해도 견적서는 보인다 */
export function useQuoteSheet(quoteNo: string) {
  const [state, setState] = useState<QuoteSheetState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      fetchQuoteSheet(quoteNo, controller.signal),
      fetchCatalogNames(controller.signal).catch(() => null),
    ])
      .then(([quote, names]) => {
        if (controller.signal.aborted) return;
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
    setState({ status: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  return { state, reload };
}

/** 화면을 연 채 iso 시각(유효기간)이 지나면 true가 된다 */
export function useTimePassed(iso: string | null) {
  const [passed, setPassed] = useState(false);

  useEffect(() => {
    if (iso === null) return;
    const at = Date.parse(iso);
    if (Number.isNaN(at)) return;
    const delay = Math.max(0, at - Date.now());
    if (delay > MAX_TIMEOUT_MS) return;
    const timer = setTimeout(() => setPassed(true), delay);
    return () => clearTimeout(timer);
  }, [iso]);

  return passed;
}
