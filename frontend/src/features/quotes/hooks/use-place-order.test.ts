// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  fakeBackend,
  json,
  type BackendCall,
} from '@/lib/api/test-backend';
import { quoteSheetFixture } from '../utils/test-quote-sheet';
import { usePlaceOrder } from './use-place-order';

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const quote = quoteSheetFixture();
const created = { orderNo: 'ORD-261029-0001' };

/** POST /orders가 차례대로 돌려줄 응답 */
function orderBackend(responses: (() => Response)[]) {
  return fakeBackend({
    'POST /api/v1/orders': () => responses.shift()!(),
  });
}

const sentKeys = (calls: BackendCall[]) =>
  calls.map((call) => call.headers.get('Idempotency-Key'));

beforeEach(() => setAccessToken('token'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('usePlaceOrder', () => {
  it('경고 확인과 함께 보내고, 성공하면 주문 상세로 간다', async () => {
    const calls = orderBackend([() => json(201, created)]);
    const { result } = renderHook(() => usePlaceOrder(quote));

    act(() => result.current.place(true));

    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith('/orders/ORD-261029-0001'),
    );
    expect(calls[0].body).toEqual({
      quoteNo: 'Q-1',
      revisionNo: 2,
      acknowledgeDfmWarnings: true,
    });
    expect(sentKeys(calls)[0]).toBeTruthy();
  });

  it('경고가 없으면 acknowledgeDfmWarnings를 보내지 않는다', async () => {
    const calls = orderBackend([() => json(201, created)]);
    const { result } = renderHook(() => usePlaceOrder(quote));

    act(() => result.current.place(false));

    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(calls[0].body).toEqual({ quoteNo: 'Q-1', revisionNo: 2 });
  });

  it('서버 오류 뒤 다시 누르면 같은 키, 거절(4xx) 뒤에는 새 키로 보낸다', async () => {
    const calls = orderBackend([
      () => apiError(500, 'INTERNAL_ERROR'),
      () => apiError(409, 'QUOTE_REVISION_CHANGED'),
      () => json(201, created),
    ]);
    const { result } = renderHook(() => usePlaceOrder(quote));

    act(() => result.current.place(true));
    await waitFor(() => expect(result.current.failure).not.toBeNull());
    act(() => result.current.place(true));
    await waitFor(() =>
      expect(result.current.failure?.message).toMatch(/견적 내용이 바뀌었어요/),
    );
    act(() => result.current.place(true));
    await waitFor(() => expect(router.push).toHaveBeenCalled());

    const [first, second, third] = sentKeys(calls);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
    expect(result.current.failure).toBeNull();
  });

  it('같은 틱에 두 번 눌러도 한 번만 보낸다', async () => {
    const calls = orderBackend([() => json(201, created)]);
    const { result } = renderHook(() => usePlaceOrder(quote));

    act(() => {
      result.current.place(true);
      result.current.place(true);
    });

    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(calls).toHaveLength(1);
  });
});
