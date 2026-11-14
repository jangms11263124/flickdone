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
const SHIPPING = {
  recipientName: '김오리',
  phone: '010-1234-5678',
  postalCode: '06220',
  address1: '서울 강남구 테헤란로 212',
  address2: '10층',
};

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
  it('경고 확인과 함께 보내고, 성공하면 주문 직후 표시와 함께 주문 상세로 간다', async () => {
    const calls = orderBackend([() => json(201, created)]);
    const { result } = renderHook(() => usePlaceOrder(quote));

    act(() => result.current.place({ acknowledgeDfmWarnings: true }));

    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith(
        '/orders/ORD-261029-0001?placed=1',
      ),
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

    act(() => result.current.place({}));

    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(calls[0].body).toEqual({ quoteNo: 'Q-1', revisionNo: 2 });
  });

  it('연결 실패 뒤 받는 분 · 배송지를 고쳐 다시 보내면 새 키로 보낸다', async () => {
    const calls = orderBackend([
      () => apiError(503, 'SERVICE_UNAVAILABLE'),
      () => apiError(503, 'SERVICE_UNAVAILABLE'),
      () => json(201, created),
    ]);
    const { result } = renderHook(() => usePlaceOrder(quote));
    const order = (note: string) => ({
      shipping: { ...SHIPPING, note },
      consents: { shippingPrivacy: true, statusNotifications: true },
    });

    act(() => result.current.place(order('문 앞')));
    await waitFor(() => expect(result.current.failure).not.toBeNull());
    act(() => result.current.place(order('문 앞')));
    await waitFor(() => expect(calls).toHaveLength(2));
    await waitFor(() => expect(result.current.placing).toBe(false));
    act(() => result.current.place(order('경비실')));
    await waitFor(() => expect(router.push).toHaveBeenCalled());

    const [first, second, third] = sentKeys(calls);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
    expect(calls[2].body).toMatchObject({ shipping: { note: '경비실' } });
  });

  it('서버가 받는 분 · 배송지 칸을 거절(400)하면 칸 오류로 넘기고 실패 안내는 띄우지 않는다', async () => {
    orderBackend([
      () =>
        json(400, {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'invalid',
            details: {
              fields: [
                { path: 'shipping.phone', message: '전화번호 형식이 아닙니다' },
                { path: 'consents.shippingPrivacy', message: '동의 필요' },
              ],
            },
          },
        }),
    ]);
    const onInvalid = vi.fn();
    const { result } = renderHook(() => usePlaceOrder(quote));

    act(() => result.current.place({ shipping: SHIPPING }, onInvalid));

    await waitFor(() =>
      expect(onInvalid).toHaveBeenCalledWith({
        phone: '연락처를 정확히 입력해주세요. 예: 010-1234-5678',
        shippingPrivacy: '배송 정보 수집 · 이용에 동의해주세요.',
      }),
    );
    expect(result.current.failure).toBeNull();
  });

  it('칸에 붙일 수 없는 400은 실패 안내로 보인다', async () => {
    orderBackend([() => apiError(400, 'VALIDATION_FAILED')]);
    const onInvalid = vi.fn();
    const { result } = renderHook(() => usePlaceOrder(quote));

    act(() => result.current.place({}, onInvalid));

    await waitFor(() => expect(result.current.failure).not.toBeNull());
    expect(onInvalid).not.toHaveBeenCalled();
  });

  it('서버 오류 뒤 다시 누르면 같은 키, 거절(4xx) 뒤에는 새 키로 보낸다', async () => {
    const calls = orderBackend([
      () => apiError(500, 'INTERNAL_ERROR'),
      () => apiError(409, 'QUOTE_REVISION_CHANGED'),
      () => json(201, created),
    ]);
    const { result } = renderHook(() => usePlaceOrder(quote));

    act(() => result.current.place({ acknowledgeDfmWarnings: true }));
    await waitFor(() => expect(result.current.failure).not.toBeNull());
    act(() => result.current.place({ acknowledgeDfmWarnings: true }));
    await waitFor(() =>
      expect(result.current.failure?.message).toMatch(/견적 내용이 바뀌었어요/),
    );
    act(() => result.current.place({ acknowledgeDfmWarnings: true }));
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
      result.current.place({ acknowledgeDfmWarnings: true });
      result.current.place({ acknowledgeDfmWarnings: true });
    });

    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(calls).toHaveLength(1);
  });
});
