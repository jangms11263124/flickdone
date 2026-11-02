'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { isApiError } from '@/lib/api';
import {
  estimateQuote,
  type DraftQuote,
  type EstimateRequest,
  type QuoteEstimate,
} from '../api/quotes-api';
import type { ItemReadiness } from '../utils/item-readiness';
import { itemSignature } from '../utils/live-estimate';

/** 마지막으로 바꾼 뒤 미리보기를 부르기까지 기다리는 시간. 연달아 고치는 동안은 부르지 않는다 (미리보기 호출 한도, docs/api.md 0장) */
export const ESTIMATE_DELAY_MS = 500;
/**
 * 서버가 아직 분석 중이라고 하면(409 QUOTE_NOT_READY) 다시 부르기까지. 처음은 분석 상태를 다시 보는 간격과 같고(docs/api.md 1장),
 * 거듭되면 두 배씩 늘려 NOT_READY_RETRY_MAX_MS에서 멈춘다. 조건을 바꾸며 쓰는 미리보기 호출 한도를 다 쓰지 않게
 */
export const NOT_READY_RETRY_MS = 3000;
export const NOT_READY_RETRY_MAX_MS = 30_000;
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

/** 받은 미리보기 하나 */
export type EstimateResult = {
  estimate: QuoteEstimate;
  /** 품목 번호 → 계산한 조건(itemSignature). 조건이 그대로인 품목은 다른 값이 바뀌어도 금액이 같다 */
  signatures: ReadonlyMap<number, string>;
  review: ReviewPreview | null;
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

export type EstimatePreviewState = ReviewPreviewState & {
  /** 마지막으로 받은 미리보기. 지금 값의 결과가 아닐 수 있다(known으로 구분). 다시 계산하는 동안 흐리게 보인다 */
  result: EstimateResult | null;
  /** 지금 값을 계산하려고 기다리거나 요청하는 중 */
  pending: boolean;
  /** 지금 값을 계산하지 못했다 (분석 중 말고). retry로 다시 부른다 */
  failed: boolean;
  /** 서버가 아직 분석 중이라고 한 품목 (409 QUOTE_NOT_READY). 잠시 뒤 저절로 다시 부른다 */
  analyzingItemNos: ReadonlySet<number>;
  retry: () => void;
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

/**
 * 화면에 보이는 조건 그대로 계산한다. 저장을 기다리지 않아도 견적 받기 판정과 같다:
 * 견적 받기는 저장이 끝나야 누를 수 있고, 저장이 실패하면 화면이 서버 값으로 돌아가 다시 부른다.
 * 재질 · 수량이 빈 품목은 보낼 수 없어 빼고, 서버가 저장된 값으로 계산한다(모두 준비됐으면 없다).
 * 적층 두께가 null(기본 두께)이면 칸을 뺀다. 서버는 null을 받지 않고, 보낸 품목에서 빠진 적층 두께는
 * 저장된 값이 아니라 null(기본 두께)로 계산한다(BE quote.service.ts previewOptions). 그래서 고정밀을 끄고 저장이 늦어도 화면 값으로 계산된다
 */
function estimateRequest(quote: DraftQuote): EstimateRequest {
  return {
    items: quote.items.flatMap(({ itemNo, options }) =>
      options.materialCode && options.quantity
        ? [
            {
              itemNo,
              materialCode: options.materialCode,
              quantity: options.quantity,
              finishCodes: options.finishCodes,
              ...(options.layerHeightMm === null
                ? {}
                : { layerHeightMm: options.layerHeightMm }),
            },
          ]
        : [],
    ),
    requestedDueDate: quote.requestedDueDate,
  };
}

async function requestEstimate(
  quote: DraftQuote,
  signal: AbortSignal,
): Promise<EstimateResult> {
  const estimate = await estimateQuote(
    quote.quoteNo,
    estimateRequest(quote),
    signal,
  );
  return {
    estimate,
    signatures: new Map(
      quote.items.map((item) => [item.itemNo, itemSignature(item)]),
    ),
    review: estimate.reviewRequired
      ? {
          notice: estimate.reviewNotice,
          itemNos: new Set(estimate.reviewItemNos),
        }
      : null,
  };
}

/** 분석 중이라 계산하지 못한 품목 (409 QUOTE_NOT_READY의 details.itemNos). 그 밖의 실패면 null */
function analyzingItems(error: unknown): number[] | null {
  if (!isApiError(error, 'QUOTE_NOT_READY')) return null;
  const { itemNos } = error.details;
  const numbers = Array.isArray(itemNos)
    ? itemNos.filter((n): n is number => typeof n === 'number')
    : [];
  return numbers.length > 0 ? numbers : null;
}

const NONE: ReadonlySet<number> = new Set();

/**
 * 02 제작 조건의 가격 미리보기(estimate). 응답 하나로 예상 금액(F2-06)과 운영자 확인 미리 안내(F2-09)를 함께 쓴다.
 * ready(모든 파일이 준비됨)면 화면 조건으로 잠시 뒤 부르고, 견적 받기와 같은 검토 조건으로 판정을 받는다(docs/api.md 5장).
 * 값이 바뀌면 검토 안내는 바로 감추고, 금액은 다시 계산하는 동안 앞 결과를 그대로 둔다.
 * 판정 실패는 known에 남기지 않아, 견적 받기를 누를 때 check가 다시 부른다
 */
export function useEstimatePreview(
  quote: DraftQuote | null,
  readiness: readonly ItemReadiness[],
  ready: boolean,
): EstimatePreviewState {
  const key = quote && ready ? previewKey(quote, readiness) : null;
  const [last, setLast] = useState<(EstimateResult & { key: string }) | null>(
    null,
  );
  // 지금 값을 계산하지 못한 까닭. analyzing이 있으면 분석 중이고, tries는 그 값으로 거듭 분석 중이라고 들은 횟수
  const [failure, setFailure] = useState<{
    key: string;
    analyzing: number[] | null;
    tries: number;
  } | null>(null);
  // check가 판정을 받지 못한 값
  const [checkFailedKey, setCheckFailedKey] = useState<string | null>(null);
  // 값이 바뀌면 앞 값의 실패 표시를 지운다. 같은 값으로 돌아와도 다시 부르는 동안은 계산하는 중으로 보이고, 견적 받기는 다시 판정한다
  const [seenKey, setSeenKey] = useState(key);
  if (seenKey !== key) {
    setSeenKey(key);
    setFailure(null);
    setCheckFailedKey(null);
  }
  // 다시 부르기(다시 계산하기 · 분석 중 다시 확인)마다 올린다
  const [attempt, setAttempt] = useState(0);
  // 결과를 받은 값. 화면이 숨었다 다시 보여 effect가 다시 돌아도(Next Activity) 같은 값이면 다시 부르지 않는다
  const settledKey = useRef<string | null>(null);
  // 요청 중인 미리보기. 잠시 뒤 부르기와 견적 받기(check)가 같은 값이면 요청 하나를 함께 기다린다
  const inflight = useRef<{
    key: string;
    promise: Promise<EstimateResult>;
  } | null>(null);

  const share = (
    requestKey: string,
    from: DraftQuote,
    signal: AbortSignal,
  ): Promise<EstimateResult> => {
    if (inflight.current?.key === requestKey) return inflight.current.promise;
    const promise = requestEstimate(from, signal);
    const entry = { key: requestKey, promise };
    inflight.current = entry;
    const clear = () => {
      if (inflight.current === entry) inflight.current = null;
    };
    promise.then(clear, clear);
    return promise;
  };

  // 부를 때의 화면 값을 보낸다. 값이 바뀌면 effect가 다시 돌며 앞 타이머 · 요청을 끊으므로 key와 어긋나지 않는다
  const send = useEffectEvent((requestKey: string, signal: AbortSignal) =>
    quote ? share(requestKey, quote, signal) : null,
  );

  useEffect(() => {
    if (!key || settledKey.current === key) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      // 기다리는 사이 견적 받기를 눌러 check가 이미 받았으면 부르지 않는다
      if (settledKey.current === key) return;
      send(key, controller.signal)?.then(
        (result) => {
          // 그사이 값이 바뀌어 끊은 요청의 결과는 버린다
          if (controller.signal.aborted) return;
          settledKey.current = key;
          setLast({ key, ...result });
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          const analyzing = analyzingItems(error);
          setFailure((previous) => ({
            key,
            analyzing,
            tries:
              analyzing && previous?.key === key && previous.analyzing
                ? previous.tries + 1
                : 0,
          }));
        },
      );
    }, ESTIMATE_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, attempt]);

  // 서버가 아직 분석 중이라고 하면 잠시 뒤 다시 부른다. 화면은 분석이 끝났다고 보는데 서버는 아닐 때(분석 상태 확인 실패 등)도 멈추지 않게
  useEffect(() => {
    if (!failure?.analyzing || failure.key !== key) return;
    const timer = setTimeout(
      () => setAttempt((count) => count + 1),
      Math.min(NOT_READY_RETRY_MS * 2 ** failure.tries, NOT_READY_RETRY_MAX_MS),
    );
    return () => clearTimeout(timer);
  }, [failure, key]);

  const current = key !== null && last?.key === key ? last : null;
  const currentFailure =
    current === null && failure?.key === key ? failure : null;

  const check = async (): Promise<
    ReviewPreview | null | typeof CHECK_FAILED
  > => {
    if (current) return current.review;
    if (!key || !quote) return CHECK_FAILED;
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
      const result = await Promise.race([
        share(key, quote, controller.signal),
        timedOut,
      ]);
      settledKey.current = key;
      setLast({ key, ...result });
      return result.review;
    } catch {
      setCheckFailedKey(key);
      return CHECK_FAILED;
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    preview: current?.review ?? null,
    known: current !== null,
    checkFailed: current === null && key !== null && checkFailedKey === key,
    check,
    result: last,
    pending: key !== null && current === null && currentFailure === null,
    failed: currentFailure !== null && currentFailure.analyzing === null,
    analyzingItemNos: currentFailure?.analyzing
      ? new Set(currentFailure.analyzing)
      : NONE,
    retry: () => {
      setFailure(null);
      setAttempt((count) => count + 1);
    },
  };
}
