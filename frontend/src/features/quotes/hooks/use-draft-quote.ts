'use client';

import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { loginHref } from '@/features/auth/utils/login-redirect';
import { createIdempotencyKey, isApiError } from '@/lib/api';
import {
  addQuoteItem,
  discardQuote,
  fetchQuote,
  finalizeQuote,
  isDraftQuote,
  patchQuote,
  patchQuoteItem,
  removeQuoteItem,
  type DraftQuote,
  type ItemOptionsPatch,
  type QuoteDetail,
} from '../api/quotes-api';
import {
  quoteEditErrorMessage,
  removeItemErrorMessage,
} from '../utils/finalize-error-message';
import { applyOptionsPatch, replaceItem } from '../utils/item-options';
import {
  reviewReasonsFromDetails,
  type ReviewReason,
} from '../utils/review-reasons';

/** 견적을 처음 불러오지 못함. 문구는 QuoteLoadError가 정한다(02 · 05 · 05-3 같은 문구) */
export type DraftLoadError = { notFound: boolean };

function loadErrorOf(error: unknown): DraftLoadError {
  // 비회원 세션 쿠키가 없으면(다른 브라우저 · 만료) 이 견적에 닿을 수 없는 것이라 없는 견적과 같게 본다
  return {
    notFound:
      isApiError(error, 'NOT_FOUND') ||
      isApiError(error, 'FORBIDDEN') ||
      isApiError(error, 'GUEST_SESSION_REQUIRED'),
  };
}

/**
 * 품목 빼기 결과. removed: 뺐다, gone: 이미 빠져 있어 화면에서도 뺐다(404),
 * reloaded: 견적을 받은 요청이라 안내하고 다시 읽었다(409), failed: 다시 빼볼 수 있는 실패
 */
export type RemoveItemResult =
  | { status: 'removed' | 'gone' | 'reloaded' }
  | { status: 'failed'; message: string };

/** 앞 상태의 같은 품목. 없으면 받은 품목 */
function previousItem(
  prevItems: DraftQuote['items'],
  item: DraftQuote['items'][number],
) {
  return prevItems.find((p) => p.itemNo === item.itemNo) ?? item;
}

/** 아직 응답을 기다리는 저장이 있는 곳 */
function busyTargets(pending: ReadonlyMap<string, number>) {
  return new Set(
    [...pending].filter(([, count]) => count > 0).map(([target]) => target),
  );
}

/** 같은 key의 작업을 앞 작업이 끝난 뒤에 실행한다 (앞 작업이 실패해도 이어서) */
function enqueue<T>(
  queues: Map<string, Promise<unknown>>,
  key: string,
  task: () => Promise<T>,
): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(task);
  queues.set(key, run);
  return run;
}

/**
 * 제작 조건 화면(02)의 DRAFT 견적. 옵션은 화면에 먼저 반영하고 저장한다.
 * - 같은 품목 · 희망일의 저장은 차례대로 보내 서버에 마지막 값이 남게 하고, 가장 최근 요청의 응답만 화면에 반영한다
 * - 다시 읽기는 가장 최근 요청의 응답만 받아들이고, 다시 읽는 사이에 바꿨거나 저장 중이던 품목 · 희망일은 화면 값을 지킨다
 * - 저장이 실패하면 서버 값으로 되돌린다. 처음 불러오기 실패만 화면 전체 오류이고, 그 뒤 다시 읽기 실패는 안내만 한다
 * - 견적 판(baseVersion)은 저장 응답의 값으로 맞춘다. AI 해석 뒤 견적이 바뀌었는지 볼 때 쓴다(되살린 되물음 숨기기).
 *   다른 곳의 저장 응답이 엇갈려 오면 가장 새 판이 아닐 수 있지만, 저장한 뒤의 판인 것은 같다.
 *   서버의 지금 판 그대로가 필요하면 저장이 끝난 뒤 다시 읽는다
 * 견적 받기(finalize)는 저장된 옵션으로 계산하므로 저장 중에는 누를 수 없게 saving을 준다 (docs/quote-api-guide.md)
 */
export function useDraftQuote(quoteNo: string) {
  const router = useRouter();
  const [quote, setQuote] = useState<DraftQuote | null>(null);
  const [loadError, setLoadError] = useState<DraftLoadError | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savingCount, setSavingCount] = useState(0);
  const [finalizing, startFinalizing] = useTransition();
  const [finalizeError, setFinalizeError] = useState<string | null>(null);
  // 바꾼 곳(item:품목 번호 · due)마다 마지막 저장 요청의 순번
  const lastRequest = useRef(new Map<string, number>());
  const requestSeq = useRef(0);
  const queues = useRef(new Map<string, Promise<unknown>>());
  // 바꾼 곳마다 아직 응답이 오지 않은 저장 수
  const pending = useRef(new Map<string, number>());
  const loadSeq = useRef(0);
  const loaded = useRef(false);
  // 이 화면에서 뺀 품목 번호
  const removed = useRef(new Set<number>());
  // 같은 견적 받기 시도는 같은 키로 (서버가 거절하면 새 키) — docs/quote-api-guide.md
  const finalizeKey = useRef<string | null>(null);
  const quotePage = `/quotes/${encodeURIComponent(quoteNo)}`;

  const nameOf = useCallback(
    (itemNo: number) =>
      quote?.items.find((item) => item.itemNo === itemNo)?.file.name,
    [quote],
  );

  /**
   * startedAt: 다시 읽기를 시작할 때의 저장 순번, busy: 그때 응답을 기다리던 곳.
   * 그 뒤에 바꿨거나 저장 중이던 곳은 읽은 값이 저장 전일 수 있어 화면 값을 지킨다(저장 응답이 따로 반영한다)
   */
  const applyLoaded = useCallback(
    (next: QuoteDetail, startedAt: number, busy: ReadonlySet<string>) => {
      if (!isDraftQuote(next)) {
        router.replace(quotePage); // 이미 견적을 받았으면 견적서(05 · 06)로
        return;
      }
      loaded.current = true;
      const keep = new Set(
        [...lastRequest.current]
          .filter(([target, seq]) => seq > startedAt || busy.has(target))
          .map(([target]) => target),
      );
      // 뺀 품목은 늦게 온 예전 목록에 있어도 되살리지 않는다 (번호는 다시 쓰지 않는다)
      const items = next.items.filter(
        (item) => !removed.current.has(item.itemNo),
      );
      setQuote((prev) =>
        prev
          ? {
              ...next,
              requestedDueDate: keep.has('due')
                ? prev.requestedDueDate
                : next.requestedDueDate,
              specFile: keep.has('spec') ? prev.specFile : next.specFile,
              items: items.map((item) =>
                keep.has(`item:${item.itemNo}`)
                  ? previousItem(prev.items, item)
                  : item,
              ),
            }
          : { ...next, items },
      );
      setLoadError(null);
    },
    [quotePage, router],
  );

  /** 다시 읽기. 겹치면 가장 최근 요청의 응답만 받아들인다 (늦게 온 예전 목록이 새 품목을 덮지 않게) */
  const reload = useCallback(() => {
    loadSeq.current += 1;
    const seq = loadSeq.current;
    const startedAt = requestSeq.current;
    const busy = busyTargets(pending.current);
    return fetchQuote(quoteNo).then(
      (next) => {
        if (seq === loadSeq.current) applyLoaded(next, startedAt, busy);
      },
      (error: unknown) => {
        if (seq !== loadSeq.current) return;
        if (loaded.current) {
          setSaveError(
            (prev) =>
              prev ??
              '최신 내용을 불러오지 못했어요. 잠시 후 새로고침해주세요.',
          );
        } else {
          setLoadError(loadErrorOf(error));
        }
      },
    );
  }, [applyLoaded, quoteNo]);

  useEffect(() => {
    reload();
  }, [reload]);

  const handleSaveError = useCallback(
    (error: unknown) => {
      if (isApiError(error, 'QUOTE_NOT_EDITABLE')) {
        router.replace(quotePage);
        return;
      }
      setSaveError(quoteEditErrorMessage(error, nameOf));
      // 화면에 먼저 바꾼 값을 서버 값으로 되돌린다. 되돌리는 동안에도 저장 중으로 두어
      // 서버에 없는 화면 값으로 미리보기 · 견적 받기를 하지 않게 한다
      setSavingCount((count) => count + 1);
      reload().finally(() => setSavingCount((count) => count - 1));
    },
    [nameOf, quotePage, reload, router],
  );

  /** 저장 하나를 시작한다: 순번을 매기고, 같은 곳의 앞 저장이 끝난 뒤 보낸다 */
  const save = useCallback(<T>(target: string, request: () => Promise<T>) => {
    requestSeq.current += 1;
    const seq = requestSeq.current;
    lastRequest.current.set(target, seq);
    const counts = pending.current;
    counts.set(target, (counts.get(target) ?? 0) + 1);
    setSaveError(null);
    setSavingCount((count) => count + 1);
    return {
      seq,
      isLatest: () => lastRequest.current.get(target) === seq,
      done: enqueue(queues.current, target, request).finally(() => {
        counts.set(target, (counts.get(target) ?? 1) - 1);
        setSavingCount((count) => count - 1);
      }),
    };
  }, []);

  const updateItem = useCallback(
    async (itemNo: number, patch: ItemOptionsPatch) => {
      setQuote((prev) => prev && applyOptionsPatch(prev, itemNo, patch));
      const request = save(`item:${itemNo}`, () =>
        patchQuoteItem(quoteNo, itemNo, patch),
      );
      try {
        const next = await request.done;
        if (!request.isLatest()) return;
        const saved = next.items.find((item) => item.itemNo === itemNo);
        if (saved)
          setQuote(
            (prev) =>
              prev && {
                ...replaceItem(prev, itemNo, () => saved),
                baseVersion: next.baseVersion,
              },
          );
      } catch (error) {
        handleSaveError(error);
      }
    },
    [handleSaveError, quoteNo, save],
  );

  const setDueDate = useCallback(
    async (requestedDueDate: string | null) => {
      setQuote((prev) => prev && { ...prev, requestedDueDate });
      const request = save('due', () =>
        patchQuote(quoteNo, { requestedDueDate }),
      );
      try {
        const next = await request.done;
        if (!request.isLatest()) return;
        setQuote(
          (prev) =>
            prev && {
              ...prev,
              requestedDueDate: next.requestedDueDate,
              baseVersion: next.baseVersion,
            },
        );
      } catch (error) {
        handleSaveError(error);
      }
    },
    [handleSaveError, quoteNo, save],
  );

  /**
   * 사양서를 붙이거나(파일 ID) 뺀다(null). 바꾸거나 뺀 이전 사양서는 서버가 지운다 (docs/api.md 5장 PATCH `specFileId`).
   * 서버는 붙인 사양서를 전용 파싱으로 읽어 품목 조건 · 희망 수령일을 덮어쓴다(2차 QA 39). 그래서 응답 전체로 화면을 맞추되,
   * 붙이는 동안 고객이 바꾼 곳(그 뒤에 보낸 저장 · 저장 중)은 화면 값을 지킨다(다시 읽기와 같은 규칙).
   * 실패는 사양서 칸이 문구로 알리게 그대로 던진다(조건 저장 실패 안내와 섞지 않는다). 견적을 더 고칠 수 없으면 견적서로 간다
   */
  const setSpecFile = useCallback(
    async (specFileId: string | null) => {
      const request = save('spec', () => patchQuote(quoteNo, { specFileId }));
      try {
        const next = await request.done;
        applyLoaded(next, request.seq, busyTargets(pending.current));
      } catch (error) {
        if (isApiError(error, 'QUOTE_NOT_EDITABLE')) router.replace(quotePage);
        throw error;
      }
    },
    [applyLoaded, quoteNo, quotePage, router, save],
  );

  /**
   * AI가 붙은 사양서를 읽었다. 서버도 같은 해석으로 specFile.interpreted를 true로 하므로 다시 읽지 않고 화면 값만 맞춘다.
   * 그사이 사양서를 바꿨으면(다른 파일 ID) 새 사양서는 아직 읽지 않았다
   */
  const markSpecInterpreted = useCallback((fileId: string) => {
    setQuote((prev) =>
      prev?.specFile?.fileId === fileId && !prev.specFile.interpreted
        ? { ...prev, specFile: { ...prev.specFile, interpreted: true } }
        : prev,
    );
  }, []);

  /** AI 해석이 서버에 저장한 운영자 확인 여부를 화면 값에 맞춘다 (interpret 응답 needsReview) */
  const setNeedsReview = useCallback((needsReview: boolean) => {
    setQuote((prev) =>
      prev && prev.needsReview !== needsReview
        ? { ...prev, needsReview }
        : prev,
    );
  }, []);

  /**
   * 품목을 뺀다. 그 품목에 저장 중인 값이 있으면 그 저장이 끝난 뒤 보낸다.
   * 응답(빼고 난 견적 전체)으로 화면을 맞추되, 그사이 바꿨거나 저장 중인 다른 품목 · 희망일은 화면 값을 지킨다.
   * 없거나 이미 뺀 품목(404) · 견적을 받은 요청(409)은 안내를 띄우고 다시 읽는다(받은 견적이면 견적서로 간다).
   * 그 밖의 실패는 문구만 돌려주어 확인 창에서 다시 누를 수 있게 한다.
   * 마지막 품목을 빼면 서버가 견적을 지워 새 견적 시작 화면으로 간다. keepQuote면 빈 견적으로 이 화면에 남는다
   */
  const removeItem = useCallback(
    async (
      itemNo: number,
      { keepQuote = false }: { keepQuote?: boolean } = {},
    ): Promise<RemoveItemResult> => {
      const request = save(`item:${itemNo}`, () =>
        removeQuoteItem(quoteNo, itemNo, { keepQuote }),
      );
      try {
        const next = await request.done;
        removed.current.add(itemNo);
        applyLoaded(next, request.seq, busyTargets(pending.current));
        if (next.items.length === 0 && !keepQuote) router.replace('/quote/new');
        return { status: 'removed' };
      } catch (error) {
        const message = removeItemErrorMessage(error);
        if (isApiError(error, 'NOT_FOUND')) {
          // 이미 빠졌다(다른 탭 등). 화면에서도 바로 빼고 다시 읽는다.
          // 견적까지 없어져 다시 읽기가 실패하면 그 안내(최신 내용을 불러오지 못함)를 남긴다
          removed.current.add(itemNo);
          setQuote(
            (prev) =>
              prev && {
                ...prev,
                items: prev.items.filter((item) => item.itemNo !== itemNo),
              },
          );
          reload().then(() => setSaveError((prev) => prev ?? message));
          return { status: 'gone' };
        }
        if (isApiError(error, 'QUOTE_NOT_EDITABLE')) {
          setSaveError(message);
          reload();
          return { status: 'reloaded' };
        }
        return { status: 'failed', message };
      }
    },
    [applyLoaded, quoteNo, reload, router, save],
  );

  /**
   * 품목이 없는 견적을 버리고 새 견적 시작 화면으로 간다. 대화로 만들던 모양 · 올리던 파일까지 고객이 다 빼
   * 견적에 남은 것이 없을 때 부른다(마지막 품목을 빼면 서버가 지우는 것과 같은 결과, 3차 QA 1번).
   * 이미 없는 견적(404)도 시작 화면으로 간다. 받은 견적(409) · 그 밖의 실패는 이 화면에 남고 다시 읽는다
   */
  const discardEmpty = useCallback(async () => {
    try {
      await discardQuote(quoteNo);
    } catch (error) {
      if (!isApiError(error, 'NOT_FOUND')) {
        reload();
        return;
      }
    }
    router.replace('/quote/new');
  }, [quoteNo, reload, router]);

  /** 올린 파일을 품목으로 넣고 목록을 다시 읽는다 (POST 응답은 품목 번호뿐) */
  const addFile = useCallback(
    async (fileId: string) => {
      setSaveError(null);
      setSavingCount((count) => count + 1);
      try {
        await addQuoteItem(quoteNo, fileId);
        await reload();
        return true;
      } catch (error) {
        handleSaveError(error);
        return false;
      } finally {
        setSavingCount((count) => count - 1);
      }
    },
    [handleSaveError, quoteNo, reload],
  );

  /**
   * 견적 받기. 운영자 확인으로 가는 결과는 확인받은 뒤(acceptReview)에만 서버가 저장한다.
   * 미리보기로 몰랐는데 서버가 확인을 요구하면(409 REVIEW_CONFIRMATION_REQUIRED) onReviewConfirmationRequired로 확인 창을 잇는다
   */
  const finalize = (
    acceptReview = false,
    onReviewConfirmationRequired?: (reasons: ReviewReason[] | null) => void,
  ) =>
    startFinalizing(async () => {
      setFinalizeError(null);
      finalizeKey.current ??= createIdempotencyKey();
      try {
        await finalizeQuote(quoteNo, finalizeKey.current, acceptReview);
        router.push(quotePage);
      } catch (error) {
        if (isApiError(error, 'QUOTE_NOT_EDITABLE')) {
          router.replace(quotePage);
          return;
        }
        // 저장되지 않았으므로 확인받은 뒤 새 키로 다시 보낸다
        if (
          isApiError(error, 'REVIEW_CONFIRMATION_REQUIRED') &&
          onReviewConfirmationRequired
        ) {
          finalizeKey.current = null;
          onReviewConfirmationRequired(reviewReasonsFromDetails(error.details));
          return;
        }
        // 비회원이 받은 견적이 운영자 검토 대상이면 로그인부터 (docs/api.md 5장 finalize, 질문사항 C11).
        // 로그인 직후 이 견적을 계정으로 가져와 제작 조건으로 돌아오고, 견적 받기를 다시 누른다
        if (isApiError(error, 'LOGIN_REQUIRED')) {
          finalizeKey.current = null;
          router.push(loginHref(`${quotePage}/edit`, 'review'));
          return;
        }
        // 서버가 분명히 거절했으면(4xx) 고친 뒤 새 시도가 되도록 키를 버린다. 연결 실패 · 5xx는 같은 키로 다시
        if (isApiError(error) && error.status >= 400 && error.status < 500) {
          finalizeKey.current = null;
        }
        setFinalizeError(quoteEditErrorMessage(error, nameOf));
      }
    });

  return {
    quote,
    loadError,
    saveError,
    saving: savingCount > 0,
    finalizing,
    finalizeError,
    nameOf,
    reload,
    updateItem,
    setDueDate,
    setSpecFile,
    markSpecInterpreted,
    setNeedsReview,
    addFile,
    removeItem,
    discardEmpty,
    finalize,
  };
}
