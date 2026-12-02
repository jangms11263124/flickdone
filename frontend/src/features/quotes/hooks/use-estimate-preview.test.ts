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
import { itemSignature } from '../utils/live-estimate';
import {
  CHECK_FAILED,
  ESTIMATE_DELAY_MS,
  NOT_READY_RETRY_MAX_MS,
  NOT_READY_RETRY_MS,
  REVIEW_CHECK_TIMEOUT_MS,
  useEstimatePreview,
} from './use-estimate-preview';

const ESTIMATE = 'POST /api/v1/quotes/Q-1/estimate';
const REFRESH = 'POST /api/v1/auth/refresh';
const NOTICE =
  '이대로 견적을 받으면 운영자 확인으로 넘어가며, 확인하는 동안에는 견적을 수정하거나 구매할 수 없어요.';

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
      draftOptions: null,
      options: {
        materialCode: 'STD_GREY',
        quantity,
        finishCodes: [],
        layerHeightMm: null,
      },
    })),
    specFile: null,
    interpretation: null,
  };
}

/** 미리보기 응답. 품목은 검토 판정에 쓰지 않아 비워 두고, 합계는 total만 바꿔 본다 */
function estimate(
  review: Pick<
    QuoteEstimate,
    'reviewRequired' | 'reviewItemNos' | 'reviewNotice'
  > &
    Partial<Pick<QuoteEstimate, 'reviewReasons'>>,
  total = 0,
): QuoteEstimate {
  return {
    currency: 'KRW',
    items: [],
    summary: {
      itemsTotal: total,
      total,
      vat: 0,
      totalWithVat: total,
      minimumOrderMet: true,
      shortfallKrw: 0,
      leadTimeBusinessDays: null,
      expectedDueDate: null,
      partial: false,
    },
    reviewReasons: [],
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
const priced = (total: number) =>
  estimate(
    { reviewRequired: false, reviewItemNos: [], reviewNotice: null },
    total,
  );
/**
 * 품목 1 · 2의 미리보기. analyzing에 든 품목은 서버가 아직 분석 중이라 계산하지 않았다(price=null, partial).
 * 나머지 품목은 5,000원
 */
function withItems(analyzing: number[] = []): QuoteEstimate {
  const items = [1, 2].map((itemNo) => {
    const pending = analyzing.includes(itemNo);
    return {
      itemNo,
      file: { fileId: `fil_${itemNo}`, name: `${itemNo}.stl` },
      analysis: {
        status: pending ? ('RUNNING' as const) : ('SUCCEEDED' as const),
      },
      calcStatus: pending ? ('NOT_COMPUTED' as const) : ('COMPUTED' as const),
      pricingSource: pending ? null : ('ENGINE' as const),
      options: {
        materialCode: 'STD_GREY',
        quantity: 5,
        finishCodes: [],
        layerHeightMm: 0.1,
        orientation: 'ORIGINAL' as const,
      },
      price: pending
        ? null
        : {
            unitPrice: 1000,
            quantityDiscountRate: 1,
            lineFixedCost: 0,
            lineTotal: 5000,
          },
      leadTimeBusinessDays: pending ? null : 3,
      dfm: { verdict: pending ? null : ('PASS' as const), checks: [] },
      itemTotalWithVat: pending ? null : 5500,
    };
  });
  const result = priced(5000 * (2 - analyzing.length));
  return {
    ...result,
    items,
    summary: { ...result.summary, partial: analyzing.length > 0 },
  };
}
/** 계산하는 동안 품목이 바뀜 */
const itemsChanged = () =>
  json(409, {
    error: {
      code: 'QUOTE_NOT_READY',
      message: '',
      details: { itemNos: [1, 2] },
    },
  });

type Props = {
  quote: DraftQuote | null;
  readiness: ItemReadiness[];
  enabled: boolean;
  saving?: boolean;
};

function renderPreview(initial: Partial<Props> = {}) {
  return renderHook(
    ({ quote, readiness, enabled, saving }: Props) =>
      useEstimatePreview(quote, readiness, enabled, saving),
    {
      initialProps: {
        quote: draft(),
        readiness: ['ready', 'ready'],
        enabled: true,
        ...initial,
      },
    },
  );
}

/** 기다리는 시간을 지나 미리보기 응답까지 반영한다 */
async function wait(ms = ESTIMATE_DELAY_MS) {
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

describe('useEstimatePreview', () => {
  it('준비되면 잠시 뒤 화면 조건으로 미리보기를 부르고, 검토 대상이면 서버 문구와 대상 품목을 준다', async () => {
    const calls = fakeBackend({ [ESTIMATE]: () => json(200, REVIEW) });
    const { result } = renderPreview();

    await wait(ESTIMATE_DELAY_MS - 1);
    expect(countCalls(calls, ESTIMATE)).toBe(0);
    await wait(1);

    expect(calls).toHaveLength(1);
    expect(calls[0].body).toEqual({
      items: [1, 2].map((itemNo) => ({
        itemNo,
        materialCode: 'STD_GREY',
        quantity: 5,
        finishCodes: [],
        layerHeightMm: null,
      })),
      requestedDueDate: null,
    });
    expect(result.current.preview?.notice).toBe(NOTICE);
    expect([...(result.current.preview?.itemNos ?? [])]).toEqual([2]);
  });

  it('적층 두께 · 희망 수령일도 화면 값으로 보내고, 재질 · 수량이 빈 품목은 빼 저장된 값으로 계산하게 한다', async () => {
    const calls = fakeBackend({ [ESTIMATE]: () => json(200, NO_REVIEW) });
    const quote = draft();
    quote.requestedDueDate = '2099-11-20';
    quote.items[0].options.layerHeightMm = 0.05;
    quote.items[1].options.materialCode = null;
    renderPreview({ quote });
    await wait();

    expect(calls[0].body).toEqual({
      items: [
        {
          itemNo: 1,
          materialCode: 'STD_GREY',
          quantity: 5,
          finishCodes: [],
          layerHeightMm: 0.05,
        },
      ],
      requestedDueDate: '2099-11-20',
    });
  });

  it('재질 · 수량을 비운 저장이 끝나기 전에는 부르지 않고, 저장이 끝나면 그 조건으로 다시 계산한다', async () => {
    // 서버처럼 보내지 않은 품목은 저장된 옵션으로 계산한다. 품목 2를 비우는 저장(PATCH)이 늦게 끝난다
    let item2Saved = true;
    const calls = fakeBackend({
      [ESTIMATE]: (call) => {
        const body = call.body as { items: { itemNo: number }[] };
        const item2 = body.items.some((i) => i.itemNo === 2) || item2Saved;
        return json(200, priced(item2 ? 10_000 : 5000));
      },
    });
    const { result, rerender } = renderPreview();
    await wait();
    expect(result.current.result?.estimate.summary.total).toBe(10_000);

    // '모든 파일에 같은 조건'으로 품목 2의 재질이 비었다. 화면은 바로 비고, 서버에는 아직 예전 재질이 있다
    const blank = draft();
    blank.items[1].options.materialCode = null;
    rerender({
      quote: blank,
      readiness: ['ready', 'needsMaterial'],
      enabled: true,
      saving: true,
    });
    await wait(NOT_READY_RETRY_MAX_MS);
    expect(countCalls(calls, ESTIMATE)).toBe(1);
    expect(result.current.pending).toBe(true);
    expect(result.current.known).toBe(false);

    // 저장이 끝나면 화면 값이 그대로여도 다시 부른다
    item2Saved = false;
    rerender({
      quote: blank,
      readiness: ['ready', 'needsMaterial'],
      enabled: true,
      saving: false,
    });
    await wait();
    expect(countCalls(calls, ESTIMATE)).toBe(2);
    expect(result.current.known).toBe(true);
    expect(result.current.result?.estimate.summary.total).toBe(5000);
  });

  it('빈 품목이 없으면 저장 중이어도 기다리지 않는다(보낸 값으로 계산한다)', async () => {
    const calls = fakeBackend({ [ESTIMATE]: () => json(200, NO_REVIEW) });
    renderPreview({ saving: true });
    await wait();
    expect(countCalls(calls, ESTIMATE)).toBe(1);
  });

  it('고정밀을 끄면 저장을 기다리지 않고 적층 두께 null을 보내 다시 부르고, 서버는 기본 두께로 계산한다', async () => {
    // 저장된 값은 고정밀(0.05). 서버처럼 보낸 품목의 적층 두께가 빠지거나 null이면 저장된 값이 아니라 기본 두께로 계산한다
    // (docs/api.md 5장 estimate, BE quote.service.ts previewOptions: patch.layerHeightMm ?? null)
    const SAVED_LAYER = 0.05;
    const calls = fakeBackend({
      [ESTIMATE]: (call) => {
        const body = call.body as {
          items: { itemNo: number; layerHeightMm?: number | null }[];
        };
        const sent = body.items.find((i) => i.itemNo === 1);
        const layer = sent ? (sent.layerHeightMm ?? null) : SAVED_LAYER;
        return json(200, priced(layer === SAVED_LAYER ? 30_000 : 10_000));
      },
    });
    const highPrecision = draft();
    highPrecision.items[0].options.layerHeightMm = SAVED_LAYER;
    const { result, rerender } = renderPreview({ quote: highPrecision });
    await wait();
    expect(result.current.result?.estimate.summary.total).toBe(30_000);

    // 고정밀을 끔: 화면 값은 바로 null이고, 저장(PATCH)은 아직 끝나지 않았다
    rerender({ quote: draft(), readiness: ['ready', 'ready'], enabled: true });
    await wait();

    expect(countCalls(calls, ESTIMATE)).toBe(2);
    expect(calls[1].body).toEqual(
      expect.objectContaining({
        items: expect.arrayContaining([
          {
            itemNo: 1,
            materialCode: 'STD_GREY',
            quantity: 5,
            finishCodes: [],
            layerHeightMm: null,
          },
        ]),
      }),
    );
    expect(result.current.known).toBe(true);
    expect(result.current.result?.estimate.summary.total).toBe(10_000);
  });

  it('받은 결과에 그때 품목마다의 조건을 함께 남긴다', async () => {
    fakeBackend({ [ESTIMATE]: () => json(200, priced(10_000)) });
    const quote = draft();
    const { result } = renderPreview({ quote });
    await wait();

    expect(result.current.result?.estimate.summary.total).toBe(10_000);
    expect(result.current.result?.signatures.get(2)).toBe(
      itemSignature(quote.items[1]),
    );
  });

  it('검토 대상이 아니면 안내가 없다', async () => {
    fakeBackend({ [ESTIMATE]: () => json(200, NO_REVIEW) });
    const { result } = renderPreview();
    await wait();
    expect(result.current.preview).toBeNull();
  });

  it('부를 수 없으면(준비된 파일이 없음 · 바꿔야 할 파일) 부르지 않는다', async () => {
    const calls = fakeBackend({ [ESTIMATE]: () => json(200, REVIEW) });
    const { result } = renderPreview({ enabled: false });
    await wait(ESTIMATE_DELAY_MS * 4);
    expect(countCalls(calls, ESTIMATE)).toBe(0);
    expect(result.current.preview).toBeNull();
    expect(result.current.pending).toBe(false);
  });

  it('값을 바꾸면 앞 안내를 바로 감추고, 연달아 바꾸는 동안은 마지막 값으로 한 번만 부른다', async () => {
    const calls = fakeBackend({ [ESTIMATE]: () => json(200, REVIEW) });
    const { result, rerender } = renderPreview();
    await wait();
    expect(result.current.preview).not.toBeNull();

    rerender({ quote: draft(6), readiness: ['ready', 'ready'], enabled: true });
    expect(result.current.preview).toBeNull();
    await wait(ESTIMATE_DELAY_MS / 2);
    rerender({ quote: draft(7), readiness: ['ready', 'ready'], enabled: true });
    await wait();

    expect(countCalls(calls, ESTIMATE)).toBe(2);
    expect(calls[1].body).toEqual(
      expect.objectContaining({
        items: [
          expect.objectContaining({ quantity: 7 }),
          expect.objectContaining({ quantity: 7 }),
        ],
      }),
    );
    expect(result.current.preview?.notice).toBe(NOTICE);
  });

  it('다시 계산하는 동안은 앞 결과를 남겨 두고(pending), 새 결과가 오면 바꾼다', async () => {
    const calls = fakeBackend({
      [ESTIMATE]: () => json(200, priced(calls.length * 10_000)),
    });
    const { result, rerender } = renderPreview();
    await wait();
    expect(result.current.known).toBe(true);
    expect(result.current.pending).toBe(false);

    rerender({ quote: draft(6), readiness: ['ready', 'ready'], enabled: true });
    expect(result.current.known).toBe(false);
    expect(result.current.pending).toBe(true);
    expect(result.current.result?.estimate.summary.total).toBe(10_000);

    await wait();
    expect(result.current.pending).toBe(false);
    expect(result.current.result?.estimate.summary.total).toBe(20_000);
  });

  it('잠깐 준비되지 않았다가 같은 값으로 돌아오면 다시 부르지 않는다', async () => {
    const calls = fakeBackend({ [ESTIMATE]: () => json(200, REVIEW) });
    const { result, rerender } = renderPreview();
    await wait();

    rerender({ quote: draft(), readiness: ['ready', 'ready'], enabled: false });
    expect(result.current.preview).toBeNull();
    rerender({ quote: draft(), readiness: ['ready', 'ready'], enabled: true });

    expect(result.current.preview?.notice).toBe(NOTICE);
    await wait();
    expect(countCalls(calls, ESTIMATE)).toBe(1);
  });

  it('파일 준비 상태가 바뀌면(분석 상태 확인 실패 → 준비됨) 다시 부른다', async () => {
    const calls = fakeBackend({ [ESTIMATE]: () => json(200, NO_REVIEW) });
    const { rerender } = renderPreview({ readiness: ['ready', 'checkFailed'] });
    await wait();
    rerender({ quote: draft(), readiness: ['ready', 'ready'], enabled: true });
    await wait();
    expect(countCalls(calls, ESTIMATE)).toBe(2);
  });

  it('분석 중인 품목은 빼고 계산한 결과를 받고, 그 품목을 분석 중으로 둔다. 분석이 끝나 준비 상태가 바뀌면 다시 부른다', async () => {
    const calls = fakeBackend({
      [ESTIMATE]: () => json(200, withItems(calls.length === 1 ? [2] : [])),
    });
    const { result, rerender } = renderPreview({
      readiness: ['ready', 'analyzing'],
    });
    await wait();

    expect(result.current.known).toBe(true);
    expect(result.current.failed).toBe(false);
    expect(result.current.result?.estimate.summary).toEqual(
      expect.objectContaining({ total: 5000, partial: true }),
    );
    expect([...result.current.analyzingItemNos]).toEqual([2]);

    // 화면도 분석 중으로 알고 있으면 서버에 다시 묻지 않고, 분석 상태가 바뀌기를 기다린다
    await wait(NOT_READY_RETRY_MS * 4);
    expect(countCalls(calls, ESTIMATE)).toBe(1);

    rerender({ quote: draft(), readiness: ['ready', 'ready'], enabled: true });
    await wait();
    expect(countCalls(calls, ESTIMATE)).toBe(2);
    expect(result.current.analyzingItemNos.size).toBe(0);
    expect(result.current.result?.estimate.summary.partial).toBe(false);
  });

  it('화면은 분석이 끝났다고 보는데 서버가 분석 중이라고 하면 잠시 뒤 다시 묻고, 거듭되면 간격을 두 배씩 늘린다', async () => {
    const calls = fakeBackend({
      [ESTIMATE]: () => json(200, withItems(calls.length < 3 ? [2] : [])),
    });
    const { result } = renderPreview({ readiness: ['ready', 'checkFailed'] });
    await wait();
    expect(countCalls(calls, ESTIMATE)).toBe(1);
    expect([...result.current.analyzingItemNos]).toEqual([2]);
    // 받은 결과가 있어 다시 묻는 동안에도 계산하는 중으로 보이지 않는다
    expect(result.current.known).toBe(true);
    expect(result.current.pending).toBe(false);

    // 첫 번째는 3초 뒤, 다시 부를 때도 잠시 기다린 뒤 부른다
    await wait(NOT_READY_RETRY_MS - 1);
    expect(countCalls(calls, ESTIMATE)).toBe(1);
    await wait(1);
    await wait();
    expect(countCalls(calls, ESTIMATE)).toBe(2);

    // 두 번째는 6초 뒤
    await wait(NOT_READY_RETRY_MS * 2 - 1);
    expect(countCalls(calls, ESTIMATE)).toBe(2);
    await wait(1);
    await wait();
    expect(countCalls(calls, ESTIMATE)).toBe(3);
    expect(result.current.analyzingItemNos.size).toBe(0);

    // 서버도 끝났으면 더 묻지 않는다
    await wait(NOT_READY_RETRY_MAX_MS * 2);
    expect(countCalls(calls, ESTIMATE)).toBe(3);
  });

  it('재질 · 수량이 빈 품목만 서버가 분석 중이라고 하면 다시 묻지 않는다(분석이 끝나도 금액이 없다)', async () => {
    const calls = fakeBackend({ [ESTIMATE]: () => json(200, withItems([2])) });
    const quote = draft();
    quote.items[1].options.materialCode = null;
    renderPreview({ quote, readiness: ['ready', 'needsMaterial'] });
    await wait();
    await wait(NOT_READY_RETRY_MS * 4);
    expect(countCalls(calls, ESTIMATE)).toBe(1);
  });

  it('계산하는 동안 품목이 바뀌었다고 하면(409 QUOTE_NOT_READY) 계산하는 중으로 두고 잠시 뒤 다시 부른다', async () => {
    const calls = fakeBackend({
      [ESTIMATE]: () =>
        calls.length === 1 ? itemsChanged() : json(200, withItems()),
    });
    const { result } = renderPreview();
    await wait();

    expect(result.current.failed).toBe(false);
    expect(result.current.pending).toBe(true);
    expect(result.current.analyzingItemNos.size).toBe(0);

    await wait(NOT_READY_RETRY_MS);
    await wait();
    expect(countCalls(calls, ESTIMATE)).toBe(2);
    expect(result.current.known).toBe(true);
    expect(result.current.pending).toBe(false);
  });

  it('서버에 다시 묻다가 실패해도(호출 한도 등) 간격을 늘려 이어서 묻는다', async () => {
    const calls = fakeBackend({
      [ESTIMATE]: () => {
        if (calls.length === 2) return apiError(429, 'RATE_LIMITED');
        return json(200, withItems(calls.length < 3 ? [2] : []));
      },
    });
    const { result } = renderPreview({ readiness: ['ready', 'checkFailed'] });
    await wait();
    // 3초 뒤 다시 물었다가 실패한다. 받은 결과가 있어 실패로 보이지 않고 분석 중으로 둔다
    await wait(NOT_READY_RETRY_MS);
    await wait();
    expect(countCalls(calls, ESTIMATE)).toBe(2);
    expect(result.current.failed).toBe(false);
    expect([...result.current.analyzingItemNos]).toEqual([2]);

    // 6초 뒤 또 묻는다
    await wait(NOT_READY_RETRY_MS * 2);
    await wait();
    expect(countCalls(calls, ESTIMATE)).toBe(3);
    expect(result.current.analyzingItemNos.size).toBe(0);
  });

  it('다시 부르기를 기다리는 사이 견적 받기가 판정을 받으면 같은 값을 또 부르지 않는다', async () => {
    const calls = fakeBackend({
      [ESTIMATE]: () =>
        calls.length === 1 ? itemsChanged() : json(200, withItems()),
    });
    const { result } = renderPreview();
    await wait();
    expect(result.current.pending).toBe(true);

    await act(async () => {
      await result.current.check();
    });
    expect(countCalls(calls, ESTIMATE)).toBe(2);
    expect(result.current.known).toBe(true);

    await wait(NOT_READY_RETRY_MAX_MS);
    expect(countCalls(calls, ESTIMATE)).toBe(2);
  });

  it('미리보기가 실패하면(호출 한도 등) 안내 없이 두고 판정을 받지 않은 것으로 둔다. retry로 다시 부른다', async () => {
    const calls = fakeBackend({
      [ESTIMATE]: () =>
        calls.length === 1
          ? apiError(429, 'RATE_LIMITED')
          : json(200, priced(10_000)),
    });
    const { result } = renderPreview();
    await wait();
    expect(result.current.preview).toBeNull();
    expect(result.current.known).toBe(false);
    expect(result.current.failed).toBe(true);
    expect(result.current.pending).toBe(false);

    // 저절로 다시 부르지 않는다
    await wait(NOT_READY_RETRY_MS * 2);
    expect(countCalls(calls, ESTIMATE)).toBe(1);

    act(() => result.current.retry());
    expect(result.current.failed).toBe(false);
    expect(result.current.pending).toBe(true);
    await wait();
    expect(countCalls(calls, ESTIMATE)).toBe(2);
    expect(result.current.known).toBe(true);
  });

  it('실패 표시는 값이 바뀌면 풀린다', async () => {
    fakeBackend({ [ESTIMATE]: () => apiError(503, 'POLICY_UNAVAILABLE') });
    const { result, rerender } = renderPreview();
    await wait();
    expect(result.current.failed).toBe(true);

    rerender({ quote: draft(6), readiness: ['ready', 'ready'], enabled: true });
    expect(result.current.failed).toBe(false);
    expect(result.current.pending).toBe(true);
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

    rerender({ quote: draft(6), readiness: ['ready', 'ready'], enabled: true });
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

    rerender({ quote: draft(6), readiness: ['ready', 'ready'], enabled: true });
    await act(async () => answer(json(200, REVIEW)));
    await wait();

    expect(countCalls(calls, ESTIMATE)).toBe(2);
    expect(result.current.preview).toBeNull();
  });

  it('실패한 값으로 돌아와도 앞 실패를 보이지 않고, 다시 부르는 동안은 계산하는 중', async () => {
    const calls = fakeBackend({
      [ESTIMATE]: () =>
        calls.length === 1
          ? apiError(429, 'RATE_LIMITED')
          : json(200, priced(calls.length * 10_000)),
    });
    const { result, rerender } = renderPreview();
    await wait();
    expect(result.current.failed).toBe(true);

    rerender({ quote: draft(6), readiness: ['ready', 'ready'], enabled: true });
    await wait();
    rerender({ quote: draft(), readiness: ['ready', 'ready'], enabled: true });

    expect(result.current.failed).toBe(false);
    expect(result.current.pending).toBe(true);
    await wait();
    expect(countCalls(calls, ESTIMATE)).toBe(3);
    expect(result.current.known).toBe(true);
  });

  it('판정을 못 받은 값으로 돌아오면 견적 받기가 다시 판정한다', async () => {
    fakeBackend({ [ESTIMATE]: () => apiError(503, 'POLICY_UNAVAILABLE') });
    const { result, rerender } = renderPreview();
    await act(async () => {
      await result.current.check();
    });
    expect(result.current.checkFailed).toBe(true);

    rerender({ quote: draft(6), readiness: ['ready', 'ready'], enabled: true });
    rerender({ quote: draft(), readiness: ['ready', 'ready'], enabled: true });
    expect(result.current.checkFailed).toBe(false);
  });

  it('견적 받기로 요청하는 중이면 잠시 뒤 부르기는 새로 부르지 않고 그 응답을 같이 쓴다', async () => {
    let answer: (response: Response) => void = () => {};
    const calls = fakeBackend({
      [ESTIMATE]: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    const { result } = renderPreview();

    let checked: unknown;
    const checking = result.current.check().then((value) => {
      checked = value;
    });
    await wait();
    expect(countCalls(calls, ESTIMATE)).toBe(1);

    await act(async () => answer(json(200, REVIEW)));
    await act(() => checking);
    expect(checked).toEqual(expect.objectContaining({ notice: NOTICE }));
    expect(result.current.known).toBe(true);
    await wait();
    expect(countCalls(calls, ESTIMATE)).toBe(1);
  });
});
