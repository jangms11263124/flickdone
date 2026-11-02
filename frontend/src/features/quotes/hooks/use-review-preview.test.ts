// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAccessToken, setAccessToken } from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';
import type { DraftQuote, QuoteEstimate } from '../api/quotes-api';
import type { ItemReadiness } from '../utils/item-readiness';
import {
  CHECK_FAILED,
  REVIEW_CHECK_TIMEOUT_MS,
  REVIEW_PREVIEW_DELAY_MS,
  useReviewPreview,
} from './use-review-preview';

const ESTIMATE = 'POST /api/v1/quotes/Q-1/estimate';
const REFRESH = 'POST /api/v1/auth/refresh';
const NOTICE =
  '운영자가 확인 중입니다. 확인이 끝나면 견적 결과를 안내해 드려요.';

function draft(quantity = 5): DraftQuote {
  return {
    quoteNo: 'Q-1',
    status: 'DRAFT',
    requestText: null,
    customerNote: null,
    requestedDueDate: null,
    needsReview: false,
    baseVersion: 'v1',
    items: [1, 2].map((itemNo) => ({
      itemNo,
      file: { fileId: `fil_${itemNo}`, name: `${itemNo}.stl` },
      options: {
        materialCode: 'STD_GREY',
        quantity,
        finishCodes: [],
        layerHeightMm: null,
      },
    })),
    interpretation: null,
  };
}

/** 미리보기 응답. 품목 · 합계는 이 훅이 보지 않아 비워 둔다 */
function estimate(
  review: Pick<
    QuoteEstimate,
    'reviewRequired' | 'reviewItemNos' | 'reviewNotice'
  >,
): QuoteEstimate {
  return {
    currency: 'KRW',
    items: [],
    summary: {
      itemsTotal: 0,
      total: 0,
      vat: 0,
      totalWithVat: 0,
      minimumOrderMet: true,
      shortfallKrw: 0,
      leadTimeBusinessDays: null,
      expectedDueDate: null,
      partial: false,
    },
    ...review,
  };
}

const REVIEW = estimate({
  reviewRequired: true,
  reviewItemNos: [2],
  reviewNotice: NOTICE,
});
const NO_REVIEW = estimate({
  reviewRequired: false,
  reviewItemNos: [],
  reviewNotice: null,
});

type Props = {
  quote: DraftQuote | null;
  readiness: ItemReadiness[];
  ready: boolean;
};

function renderPreview(initial: Partial<Props> = {}) {
  return renderHook(
    ({ quote, readiness, ready }: Props) =>
      useReviewPreview(quote, readiness, ready),
    {
      initialProps: {
        quote: draft(),
        readiness: ['ready', 'ready'],
        ready: true,
        ...initial,
      },
    },
  );
}

/** 기다리는 시간을 지나 미리보기 응답까지 반영한다 */
async function wait(ms = REVIEW_PREVIEW_DELAY_MS) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setAccessToken(null);
});

describe('useReviewPreview', () => {
  it('준비되면 잠시 뒤 저장된 옵션으로 미리보기를 부르고, 검토 대상이면 서버 문구와 대상 품목을 준다', async () => {
    const calls = fakeBackend({ [ESTIMATE]: () => json(200, REVIEW) });
    const { result } = renderPreview();

    await wait(REVIEW_PREVIEW_DELAY_MS - 1);
    expect(countCalls(calls, ESTIMATE)).toBe(0);
    await wait(1);

    expect(calls).toHaveLength(1);
    expect(calls[0].body).toEqual({});
    expect(result.current.preview?.notice).toBe(NOTICE);
    expect([...(result.current.preview?.itemNos ?? [])]).toEqual([2]);
  });

  it('검토 대상이 아니면 안내가 없다', async () => {
    fakeBackend({ [ESTIMATE]: () => json(200, NO_REVIEW) });
    const { result } = renderPreview();
    await wait();
    expect(result.current.preview).toBeNull();
  });

  it('준비되지 않았으면(분석 중 · 저장 중) 부르지 않는다', async () => {
    const calls = fakeBackend({ [ESTIMATE]: () => json(200, REVIEW) });
    const { result } = renderPreview({ ready: false });
    await wait(REVIEW_PREVIEW_DELAY_MS * 4);
    expect(countCalls(calls, ESTIMATE)).toBe(0);
    expect(result.current.preview).toBeNull();
  });

  it('값을 바꾸면 앞 안내를 바로 감추고, 연달아 바꾸는 동안은 마지막 값으로 한 번만 부른다', async () => {
    const calls = fakeBackend({ [ESTIMATE]: () => json(200, REVIEW) });
    const { result, rerender } = renderPreview();
    await wait();
    expect(result.current.preview).not.toBeNull();

    rerender({ quote: draft(6), readiness: ['ready', 'ready'], ready: true });
    expect(result.current.preview).toBeNull();
    await wait(REVIEW_PREVIEW_DELAY_MS / 2);
    rerender({ quote: draft(7), readiness: ['ready', 'ready'], ready: true });
    await wait();

    expect(countCalls(calls, ESTIMATE)).toBe(2);
    expect(result.current.preview?.notice).toBe(NOTICE);
  });

  it('저장하느라 잠깐 준비되지 않았다가 같은 값으로 돌아오면 다시 부르지 않는다', async () => {
    const calls = fakeBackend({ [ESTIMATE]: () => json(200, REVIEW) });
    const { result, rerender } = renderPreview();
    await wait();

    rerender({ quote: draft(), readiness: ['ready', 'ready'], ready: false });
    expect(result.current.preview).toBeNull();
    rerender({ quote: draft(), readiness: ['ready', 'ready'], ready: true });

    expect(result.current.preview?.notice).toBe(NOTICE);
    await wait();
    expect(countCalls(calls, ESTIMATE)).toBe(1);
  });

  it('파일 준비 상태가 바뀌면(분석 상태 확인 실패 → 준비됨) 다시 부른다', async () => {
    const calls = fakeBackend({ [ESTIMATE]: () => json(200, NO_REVIEW) });
    const { rerender } = renderPreview({ readiness: ['ready', 'checkFailed'] });
    await wait();
    rerender({ quote: draft(), readiness: ['ready', 'ready'], ready: true });
    await wait();
    expect(countCalls(calls, ESTIMATE)).toBe(2);
  });

  it('미리보기가 실패하면(호출 한도 등) 안내 없이 두고, 판정을 받지 않은 것으로 둔다', async () => {
    fakeBackend({ [ESTIMATE]: () => apiError(429, 'RATE_LIMITED') });
    const { result } = renderPreview();
    await wait();
    expect(result.current.preview).toBeNull();
    expect(result.current.known).toBe(false);
  });

  it('판정을 받았으면 check는 다시 부르지 않고 그 결과를 준다', async () => {
    const calls = fakeBackend({ [ESTIMATE]: () => json(200, REVIEW) });
    const { result } = renderPreview();
    await wait();
    expect(result.current.known).toBe(true);

    let checked: unknown;
    await act(async () => {
      checked = await result.current.check();
    });

    expect(checked).toEqual(result.current.preview);
    expect(countCalls(calls, ESTIMATE)).toBe(1);
  });

  it('판정 전(바꾼 직후)이면 check가 기다리지 않고 바로 불러 결과를 남긴다', async () => {
    const calls = fakeBackend({ [ESTIMATE]: () => json(200, REVIEW) });
    const { result } = renderPreview();
    expect(result.current.known).toBe(false);

    let checked: unknown;
    await act(async () => {
      checked = await result.current.check();
    });

    expect(countCalls(calls, ESTIMATE)).toBe(1);
    expect(checked).toEqual(expect.objectContaining({ notice: NOTICE }));
    expect(result.current.known).toBe(true);
    expect(result.current.preview?.notice).toBe(NOTICE);
    // 이미 받은 값이라 잠시 뒤에도 다시 부르지 않는다
    await wait();
    expect(countCalls(calls, ESTIMATE)).toBe(1);
  });

  it('앞서 실패했으면 check가 다시 부른다', async () => {
    const calls = fakeBackend({
      [ESTIMATE]: () =>
        calls.length === 1 ? apiError(429, 'RATE_LIMITED') : json(200, REVIEW),
    });
    const { result } = renderPreview();
    await wait();
    expect(result.current.known).toBe(false);

    let checked: unknown;
    await act(async () => {
      checked = await result.current.check();
    });

    expect(countCalls(calls, ESTIMATE)).toBe(2);
    expect(checked).toEqual(expect.objectContaining({ notice: NOTICE }));
  });

  it('check도 실패하면 CHECK_FAILED이고, 값이 바뀌면 그 표시는 풀린다', async () => {
    fakeBackend({ [ESTIMATE]: () => apiError(503, 'POLICY_UNAVAILABLE') });
    const { result, rerender } = renderPreview();

    let checked: unknown;
    await act(async () => {
      checked = await result.current.check();
    });

    expect(checked).toBe(CHECK_FAILED);
    expect(result.current.known).toBe(false);
    expect(result.current.checkFailed).toBe(true);

    rerender({ quote: draft(6), readiness: ['ready', 'ready'], ready: true });
    expect(result.current.checkFailed).toBe(false);
  });

  it('로그인 토큰 갱신이 늦어져도 10초가 지나면 판정을 못 받은 것으로 끝내고, 갱신은 끊지 않는다', async () => {
    setAccessToken('expired-token');
    let finishRefresh: (response: Response) => void = () => {};
    const calls = fakeBackend({
      [ESTIMATE]: () => apiError(401, 'UNAUTHORIZED'),
      [REFRESH]: () =>
        new Promise<Response>((resolve) => {
          finishRefresh = resolve;
        }),
    });
    const { result } = renderPreview();

    let checked: unknown;
    const checking = result.current.check().then((value) => {
      checked = value;
    });
    await wait(REVIEW_CHECK_TIMEOUT_MS - 1);
    expect(countCalls(calls, REFRESH)).toBe(1);
    expect(checked).toBeUndefined();

    await wait(1);
    await act(() => checking);
    expect(checked).toBe(CHECK_FAILED);
    expect(result.current.checkFailed).toBe(true);

    // 다른 요청과 함께 쓰는 갱신은 그대로 이어져 늦게라도 새 토큰을 남긴다
    await act(async () =>
      finishRefresh(json(200, { accessToken: 'new-token', expiresIn: 900 })),
    );
    expect(getAccessToken()).toBe('new-token');
    expect(countCalls(calls, REFRESH)).toBe(1);
  });

  it('응답이 오기 전에 값이 바뀌면 늦게 온 앞 결과는 버린다', async () => {
    let answer: (response: Response) => void = () => {};
    const calls = fakeBackend({
      [ESTIMATE]: () =>
        calls.length === 1
          ? new Promise<Response>((resolve) => {
              answer = resolve;
            })
          : json(200, NO_REVIEW),
    });
    const { result, rerender } = renderPreview();
    await wait();
    expect(countCalls(calls, ESTIMATE)).toBe(1);

    rerender({ quote: draft(6), readiness: ['ready', 'ready'], ready: true });
    await act(async () => answer(json(200, REVIEW)));
    await wait();

    expect(countCalls(calls, ESTIMATE)).toBe(2);
    expect(result.current.preview).toBeNull();
  });
});
