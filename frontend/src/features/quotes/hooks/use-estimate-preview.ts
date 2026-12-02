'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { isApiError } from '@/lib/api';
import {
  estimateQuote,
  type DraftQuote,
  type EstimateRequest,
  type QuoteEstimate,
} from '../api/quotes-api';
import { canFinalize, type ItemReadiness } from '../utils/item-readiness';
import { isServerAnalyzing, itemSignature } from '../utils/live-estimate';
import type { ReviewReason } from '../utils/review-reasons';

/** 마지막으로 바꾼 뒤 미리보기를 부르기까지 기다리는 시간. 연달아 고치는 동안은 부르지 않는다 (미리보기 호출 한도, docs/api.md 0장) */
export const ESTIMATE_DELAY_MS = 500;
/**
 * 서버가 아직 다 계산하지 못했을 때 다시 부르기까지: 화면은 분석이 끝났다고 보는데 서버는 분석 중이라고 하거나,
 * 계산하는 동안 품목이 바뀌었을 때(409 QUOTE_NOT_READY). 처음은 분석 상태를 다시 보는 간격과 같고(docs/api.md 1장),
 * 거듭되면 두 배씩 늘려 NOT_READY_RETRY_MAX_MS에서 멈춘다. 조건을 바꾸며 쓰는 미리보기 호출 한도를 다 쓰지 않게
 */
export const NOT_READY_RETRY_MS = 3000;
export const NOT_READY_RETRY_MAX_MS = 30_000;
/** 견적 받기를 누르고 판정을 기다리는 최대 시간. 로그인 토큰 갱신을 기다리는 시간까지 포함한다 */
export const REVIEW_CHECK_TIMEOUT_MS = 10_000;

/** 견적 받기를 누를 때 판정을 받지 못함 (오류 · 시간 초과) */
export const CHECK_FAILED = 'failed';

/** 지금 조건으로 견적을 받으면 운영자 확인으로 간다. 안내는 서버 문구, 사유는 서버가 고객용으로 보낸 것만 쓴다 */
export type ReviewPreview = {
  notice: string | null;
  /** 검토 대상 품목. 견적 전체에 대한 사유만 있으면 비어 있다 */
  itemNos: ReadonlySet<number>;
  /** 고객 화면 태그용 사유 (docs/api.md 5장 estimate reviewReasons, 2026-11-19) */
  reasons: readonly ReviewReason[];
};

/** 받은 미리보기 하나 */
export type EstimateResult = {
  estimate: QuoteEstimate;
  /** 품목 번호 → 계산한 조건(itemSignature). 조건이 그대로인 품목은 다른 값이 바뀌어도 금액이 같다 */
  signatures: ReadonlyMap<number, string>;
  review: ReviewPreview | null;
  /** 서버가 아직 분석 중이라 계산하지 않은 품목 (analysis.status QUEUED · RUNNING, price=null) */
  analyzingItemNos: ReadonlySet<number>;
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
  /** 지금 값을 계산하지 못했다. retry로 다시 부른다 */
  failed: boolean;
  /** 지금 값의 결과에서 서버가 아직 분석 중이라 계산하지 않은 품목 */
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
 * 저장이 끝난 뒤에 불러야 하는지. 재질 · 수량이 빈 품목은 서버가 저장된 값으로 계산하는데, 저장 중이면 그 값이 화면과 다를 수 있다
 * (다른 파일 조건을 '모든 파일에 같은 조건'으로 비우는 저장이 늦을 때 예전 재질로 금액이 더해진다)
 */
function waitsForSave(quote: DraftQuote, saving: boolean) {
  return (
    saving &&
    quote.items.some(
      ({ options }) => !options.materialCode || !options.quantity,
    )
  );
}

/**
 * 화면에 보이는 조건 그대로 계산한다. 저장을 기다리지 않아도 견적 받기 판정과 같다:
 * 견적 받기는 저장이 끝나야 누를 수 있고, 저장이 실패하면 화면이 서버 값으로 돌아가 다시 부른다.
 * 재질 · 수량이 빈 품목은 보낼 수 없어 빼고, 서버는 저장된 값으로 보고 그 품목만 price=null로 둔다(docs/api.md 5장 estimate).
 * 그래서 빈 품목은 저장이 끝나야 화면과 같게 계산된다(waitsForSave).
 * 적층 두께는 null(기본 두께)도 그대로 보낸다. 서버는 저장된 두께를 이어받지 않고 기본 두께로 계산한다(docs/api.md 5장 estimate).
 * 그래서 고정밀을 끄고 저장이 늦어도 화면 값으로 계산된다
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
              layerHeightMm: options.layerHeightMm,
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
          reasons: estimate.reviewReasons,
        }
      : null,
    analyzingItemNos: new Set(
      estimate.items.filter(isServerAnalyzing).map((item) => item.itemNo),
    ),
  };
}

const NONE: ReadonlySet<number> = new Set();

type Recheck = { key: string; tries: number };

/** 같은 값으로 거듭 다시 부르면 횟수를 올리고(간격이 늘어난다), 값이 바뀌었으면 처음부터 */
const recheckAgain =
  (key: string) =>
  (previous: Recheck | null): Recheck => ({
    key,
    tries: previous?.key === key ? previous.tries + 1 : 0,
  });

/** 같은 값으로 다시 묻던 중이면 이어서 묻고(횟수를 올린다), 아니면 그대로 둔다 */
const recheckIfAsking =
  (key: string) =>
  (previous: Recheck | null): Recheck | null =>
    previous?.key === key ? recheckAgain(key)(previous) : previous;

/**
 * 받은 결과에 맞춰 다시 부르기를 정한다: stale이면 이어서 묻고, 아니면 그친다.
 * 그사이 값이 바뀌어 다른 값을 다시 부르는 중이면 건드리지 않는다
 */
const recheckFor =
  (key: string, stale: boolean) =>
  (previous: Recheck | null): Recheck | null => {
    if (previous && previous.key !== key) return previous;
    return stale ? recheckAgain(key)(previous) : null;
  };

/**
 * 서버는 분석 중이라는데 화면은 끝났다고 보는 품목이 있다(분석 상태 확인 실패 등). 화면의 분석 상태가 바뀌기를 기다리면 멈추므로 서버에 다시 묻는다.
 * 재질 · 수량이 빈 품목은 분석이 끝나도 금액이 없어 다시 묻지 않는다. readiness는 quote.items 순서다
 */
function waitsOnServer(
  quote: DraftQuote,
  readiness: readonly ItemReadiness[],
  result: EstimateResult,
) {
  return quote.items.some((item, index) => {
    const state = readiness[index];
    return (
      result.analyzingItemNos.has(item.itemNo) &&
      state !== undefined &&
      canFinalize(state)
    );
  });
}

/**
 * 02 제작 조건의 가격 미리보기(estimate). 응답 하나로 예상 금액(F2-06)과 운영자 확인 미리 안내(F2-09)를 함께 쓴다.
 * enabled면 화면 조건으로 잠시 뒤 부르고, 견적 받기와 같은 검토 조건으로 판정을 받는다(docs/api.md 5장).
 * 서버는 분석 중이거나 재질 · 수량이 빈 품목을 price=null로 두고 준비된 품목만 계산한다(partial).
 * 분석 중인 품목은 화면이 분석 상태를 다시 보다가 끝나면 readiness가 바뀌어 다시 부른다.
 * 값이 바뀌면 검토 안내는 바로 감추고, 금액은 다시 계산하는 동안 앞 결과를 그대로 둔다.
 * 판정 실패는 known에 남기지 않아, 견적 받기를 누를 때 check가 다시 부른다
 */
export function useEstimatePreview(
  quote: DraftQuote | null,
  /** 품목 순서대로의 준비 상태. 바뀌면(분석이 끝남 등) 다시 부른다 */
  readiness: readonly ItemReadiness[],
  /** 미리보기를 부를 수 있음 (계산할 수 있는 파일이 있고 바꿔야 할 파일이 없음) */
  enabled: boolean,
  /** 견적에 저장 중인 값이 있음. 재질 · 수량이 빈 품목이 있으면 저장이 끝난 뒤 부른다 */
  saving = false,
  /**
   * 견적 값에는 없지만 검토 판정을 바꾸는 것. 바뀌면 다시 부른다.
   * 예: 붙인 사양서 · AI 해석 회차 (사양서를 붙이고 읽지 않으면 운영자 확인, docs/api.md 5장 finalize)
   */
  reviewInputs = '',
): EstimatePreviewState {
  const reviewSuffix = reviewInputs ? `|${reviewInputs}` : '';
  const key =
    quote && enabled ? `${previewKey(quote, readiness)}${reviewSuffix}` : null;
  // 기다리는 동안은 계산하는 중으로 보이고, 저장이 끝나면 같은 값이어도 부른다
  const waiting = quote !== null && waitsForSave(quote, saving);
  const [last, setLast] = useState<(EstimateResult & { key: string }) | null>(
    null,
  );
  // 지금 값을 계산하지 못한 값
  const [failedKey, setFailedKey] = useState<string | null>(null);
  // 서버가 아직 다 계산하지 못해 잠시 뒤 다시 부를 값. tries는 그 값으로 거듭 다시 부른 횟수
  const [recheck, setRecheck] = useState<Recheck | null>(null);
  // check가 판정을 받지 못한 값
  const [checkFailedKey, setCheckFailedKey] = useState<string | null>(null);
  // 값이 바뀌면 앞 값의 실패 표시를 지운다. 같은 값으로 돌아와도 다시 부르는 동안은 계산하는 중으로 보이고, 견적 받기는 다시 판정한다
  const [seenKey, setSeenKey] = useState(key);
  if (seenKey !== key) {
    setSeenKey(key);
    setFailedKey(null);
    setRecheck(null);
    setCheckFailedKey(null);
  }
  // 다시 부르기(다시 계산하기 · 서버에 다시 확인)마다 올린다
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

  // 결과를 받은 때의 화면 값으로 판단한다. 값이 바뀌었으면 요청을 끊어 결과를 버리므로 key와 어긋나지 않는다
  const isStale = useEffectEvent((result: EstimateResult) =>
    quote ? waitsOnServer(quote, readiness, result) : false,
  );

  useEffect(() => {
    if (!key || waiting || settledKey.current === key) return;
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
          setRecheck(recheckFor(key, isStale(result)));
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          // 계산하는 동안 품목이 바뀌었다(docs/api.md 5장 estimate). 계산하는 중으로 두고 다시 부른다
          if (isApiError(error, 'QUOTE_NOT_READY')) {
            setRecheck(recheckAgain(key));
            return;
          }
          setFailedKey(key);
          // 다시 묻던 중이면 실패해도 이어서 묻는다. 멈추면 받은 결과의 '분석 중'이 그대로 남는다
          setRecheck(recheckIfAsking(key));
        },
      );
    }, ESTIMATE_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, attempt, waiting]);

  // 서버가 아직 다 계산하지 못했으면 잠시 뒤 다시 부른다. 받은 결과가 있어도 다시 부르게 받은 표시를 지운다
  useEffect(() => {
    if (recheck?.key !== key) return;
    const timer = setTimeout(
      () => {
        settledKey.current = null;
        setAttempt((count) => count + 1);
      },
      Math.min(NOT_READY_RETRY_MS * 2 ** recheck.tries, NOT_READY_RETRY_MAX_MS),
    );
    return () => clearTimeout(timer);
  }, [recheck, key]);

  const current = key !== null && last?.key === key ? last : null;
  const failed = current === null && key !== null && failedKey === key;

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
      // 잠시 뒤 부르기와 같이 다시 물을지 정한다. 앞서 예약한 다시 부르기가 받은 값을 또 부르지 않게
      setRecheck(recheckFor(key, waitsOnServer(quote, readiness, result)));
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
    pending: key !== null && current === null && !failed,
    failed,
    analyzingItemNos: current?.analyzingItemNos ?? NONE,
    retry: () => {
      setFailedKey(null);
      setAttempt((count) => count + 1);
    },
  };
}
