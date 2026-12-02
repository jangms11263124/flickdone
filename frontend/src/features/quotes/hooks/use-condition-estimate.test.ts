// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';
import type { QuoteEstimate } from '../api/quotes-api';
import { initialDraft, type ConditionDraft } from '../utils/condition-change';
import { quoteSheetFixture, sheetItem } from '../utils/test-quote-sheet';
import { ESTIMATE_DELAY_MS } from './use-estimate-preview';
import { useConditionEstimate } from './use-condition-estimate';

const ESTIMATE = 'POST /api/v1/quotes/Q-1/estimate';
const quote = quoteSheetFixture({ items: [sheetItem(1), sheetItem(2)] });

function withQuantity(quantity: number): ConditionDraft {
  return new Map(initialDraft(quote)).set(1, {
    ...quote.items[0].options,
    quantity,
  });
}

const estimate = (totalWithVat: number): QuoteEstimate => ({
  currency: 'KRW',
  items: quote.items.map((item) => ({ ...item, itemTotalWithVat: null })),
  summary: { ...quote.summary, totalWithVat },
  reviewRequired: false,
  reviewItemNos: [],
  reviewNotice: null,
  reviewReasons: [],
});

function renderEstimate(draft: ConditionDraft) {
  return renderHook(
    ({ draft: current }: { draft: ConditionDraft }) =>
      useConditionEstimate(quote, current),
    { initialProps: { draft } },
  );
}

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
});

describe('useConditionEstimate', () => {
  it('바꾼 품목이 없으면 부르지 않는다', async () => {
    const calls = fakeBackend({});
    const { result } = renderEstimate(initialDraft(quote));

    await wait();

    expect(calls).toHaveLength(0);
    expect(result.current).toMatchObject({ pending: false, failed: false });
  });

  it('바꾸면 0.5초 모아 바꾼 품목만 한 번 보내고, 받은 결과를 지금 조건의 결과로 둔다', async () => {
    const calls = fakeBackend({ [ESTIMATE]: () => json(200, estimate(30000)) });
    const { result, rerender } = renderEstimate(withQuantity(11));
    rerender({ draft: withQuantity(12) });
    expect(result.current.pending).toBe(true);

    await wait(ESTIMATE_DELAY_MS - 1);
    expect(countCalls(calls, ESTIMATE)).toBe(0);
    await wait(1);

    expect(countCalls(calls, ESTIMATE)).toBe(1);
    expect(calls[0].body).toEqual({
      items: [
        {
          itemNo: 1,
          materialCode: 'STD_GREY',
          quantity: 12,
          finishCodes: [],
          layerHeightMm: 0.1,
        },
      ],
    });
    expect(result.current).toMatchObject({ current: true, pending: false });
    expect(result.current.estimate?.summary.totalWithVat).toBe(30000);
  });

  it('다시 바꾸면 앞 결과를 둔 채 계산하는 중이 된다', async () => {
    fakeBackend({ [ESTIMATE]: () => json(200, estimate(30000)) });
    const { result, rerender } = renderEstimate(withQuantity(11));
    await wait();

    rerender({ draft: withQuantity(12) });

    expect(result.current).toMatchObject({ current: false, pending: true });
    expect(result.current.estimate?.summary.totalWithVat).toBe(30000);
  });

  it('계산하지 못하면 failed, 다시 계산하기로 같은 조건을 다시 부른다', async () => {
    let fail = true;
    const calls = fakeBackend({
      [ESTIMATE]: () =>
        fail ? apiError(429, 'RATE_LIMITED') : json(200, estimate(30000)),
    });
    const { result } = renderEstimate(withQuantity(11));
    await wait();
    expect(result.current).toMatchObject({
      failed: true,
      pending: false,
      locked: null,
    });

    fail = false;
    act(() => result.current.retry());
    await wait();

    expect(countCalls(calls, ESTIMATE)).toBe(2);
    expect(result.current).toMatchObject({ failed: false, current: true });
  });

  it('대화상자가 닫히면(enabled=false) 기다리던 미리보기를 끊고 부르지 않는다', async () => {
    const calls = fakeBackend({ [ESTIMATE]: () => json(200, estimate(30000)) });
    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useConditionEstimate(quote, withQuantity(11), enabled),
      { initialProps: { enabled: true } },
    );
    await wait(ESTIMATE_DELAY_MS - 1);

    rerender({ enabled: false });
    await wait();

    expect(countCalls(calls, ESTIMATE)).toBe(0);
    expect(result.current.pending).toBe(false);
  });

  it('유효기간이 지나면(410) 잠그고 조건을 바꿔도 더 부르지 않는다', async () => {
    const calls = fakeBackend({
      [ESTIMATE]: () => apiError(410, 'QUOTE_EXPIRED'),
    });
    const { result, rerender } = renderEstimate(withQuantity(11));
    await wait();
    expect(result.current.locked).toBe('expired');

    rerender({ draft: withQuantity(12) });
    await wait();

    expect(countCalls(calls, ESTIMATE)).toBe(1);
    expect(result.current).toMatchObject({ locked: 'expired', failed: true });
  });

  it('그사이 견적 상태가 바뀌면(409 QUOTE_NOT_EDITABLE) 다시 불러오게 잠근다', async () => {
    fakeBackend({ [ESTIMATE]: () => apiError(409, 'QUOTE_NOT_EDITABLE') });
    const { result } = renderEstimate(withQuantity(11));
    await wait();

    expect(result.current.locked).toBe('notEditable');
  });
});
