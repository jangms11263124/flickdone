'use client';

import { useEffect, useRef, useState } from 'react';
import { estimateQuote, type DraftQuote } from '../api/quotes-api';
import type { ItemReadiness } from '../utils/item-readiness';

/** 마지막으로 바꾼 뒤 미리보기를 부르기까지 기다리는 시간. 연달아 고치는 동안은 부르지 않는다 (미리보기 호출 한도, docs/api.md 0장) */
export const REVIEW_PREVIEW_DELAY_MS = 500;
/** 견적 받기를 누르고 판정을 기다리는 최대 시간. 로그인 토큰 갱신을 기다리는 시간까지 포함한다 */
export const REVIEW_CHECK_TIMEOUT_MS = 10_000;

/** 견적 받기를 누를 때 판정을 받지 못함 (오류 · 시간 초과) */
export const CHECK_FAILED = 'failed';

/** 지금 조건으로 견적을 받으면 운영자 확인으로 간다. 안내는 서버 문구만 쓰고 내부 사유 코드는 받지 않는다 */
export type ReviewPreview = {
  notice: string | null;
  /** 검토 대상 품목. 견적 전체에 대한 사유만 있으면 비어 있다 */
  itemNos: ReadonlySet<number>;
};

export type ReviewPreviewState = {
  /** 지금 값의 판정이 끝났고 검토 대상이면 안내 · 대상 품목 */
  preview: ReviewPreview | null;
  /** 지금 값의 판정을 받았는지. 바꾼 직후 · 요청 중 · 실패면 false */
  known: boolean;
  /** 지금 값으로 check를 불렀는데 판정을 받지 못했다. 값이 바뀌면 다시 false */
  checkFailed: boolean;
  /**
   * 지금 값의 판정을 바로 받아 온다. 오류가 나거나 REVIEW_CHECK_TIMEOUT_MS 안에 못 받으면 CHECK_FAILED.
   * 시간이 넘으면 이 요청만 끊는다. 다른 요청과 함께 쓰는 로그인 토큰 갱신은 끊지 않는다
   */
  check: () => Promise<ReviewPreview | null | typeof CHECK_FAILED>;
};

/** 미리보기 결과를 바꿀 수 있는 값. 같으면 다시 부르지 않는다 */
function previewKey(quote: DraftQuote, readiness: readonly ItemReadiness[]) {
  return JSON.stringify([
    quote.quoteNo,
    quote.requestText,
    quote.customerNote,
    quote.requestedDueDate,
    quote.needsReview,
    quote.items.map((item) => [item.itemNo, item.file.fileId, item.options]),
    readiness,
  ]);
}

async function requestPreview(
  quoteNo: string,
  signal: AbortSignal,
): Promise<ReviewPreview | null> {
  const estimate = await estimateQuote(quoteNo, signal);
  return estimate.reviewRequired
    ? {
        notice: estimate.reviewNotice,
        itemNos: new Set(estimate.reviewItemNos),
      }
    : null;
}

/**
 * 02에서 견적 받기 전에 운영자 확인이 필요한지 미리 본다 (F2-09).
 * ready(모든 파일이 준비되고 저장이 끝남)일 때 저장된 옵션으로 미리보기(estimate)를 부르면 서버가 견적 받기와 같은 검토 조건으로 판정한다(docs/api.md 5장).
 * 값이 바뀌면 앞 결과는 바로 감추고 잠시 뒤 다시 부른다. 실패는 기록하지 않아, 견적 받기를 누를 때 check가 다시 부른다
 */
export function useReviewPreview(
  quote: DraftQuote | null,
  readiness: readonly ItemReadiness[],
  ready: boolean,
): ReviewPreviewState {
  const key = quote && ready ? previewKey(quote, readiness) : null;
  const quoteNo = quote?.quoteNo;
  const [result, setResult] = useState<{
    key: string;
    preview: ReviewPreview | null;
  } | null>(null);
  // 결과를 받은 값. 화면이 숨었다 다시 보여 effect가 다시 돌아도(Next Activity) 같은 값이면 다시 부르지 않는다
  const settledKey = useRef<string | null>(null);

  useEffect(() => {
    if (!key || !quoteNo || settledKey.current === key) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      // 기다리는 사이 견적 받기를 눌러 check가 이미 받았으면 부르지 않는다
      if (settledKey.current === key) return;
      requestPreview(quoteNo, controller.signal).then(
        (preview) => {
          // 그사이 값이 바뀌어 끊은 요청의 결과는 버린다
          if (controller.signal.aborted) return;
          settledKey.current = key;
          setResult({ key, preview });
        },
        () => undefined,
      );
    }, REVIEW_PREVIEW_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, quoteNo]);

  const current = key !== null && result?.key === key ? result : null;
  // check가 판정을 받지 못한 값. 값이 바뀌면 저절로 풀린다
  const [checkFailedKey, setCheckFailedKey] = useState<string | null>(null);

  const check = async (): Promise<
    ReviewPreview | null | typeof CHECK_FAILED
  > => {
    if (current) return current.preview;
    if (!key || !quoteNo) return CHECK_FAILED;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REVIEW_CHECK_TIMEOUT_MS);
    // apiRequest가 401 뒤 로그인 토큰 갱신을 기다리는 동안에는 요청 신호가 닿지 않는다.
    // 그래서 시간이 넘으면 요청을 끊는 것과 별개로 기다림 자체를 끝낸다(갱신은 다른 요청과 함께 쓰므로 끊지 않는다)
    const timedOut = new Promise<never>((_, reject) => {
      controller.signal.addEventListener(
        'abort',
        () => reject(new Error('timeout')),
        { once: true },
      );
    });
    try {
      const preview = await Promise.race([
        requestPreview(quoteNo, controller.signal),
        timedOut,
      ]);
      settledKey.current = key;
      setResult({ key, preview });
      return preview;
    } catch {
      setCheckFailedKey(key);
      return CHECK_FAILED;
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    preview: current?.preview ?? null,
    known: current !== null,
    checkFailed: current === null && key !== null && checkFailedKey === key,
    check,
  };
}
