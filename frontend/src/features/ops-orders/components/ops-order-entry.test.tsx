// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpsOrdersPage from '@/app/(backoffice)/ops/orders/page';
import OpsOrderEntryPage from '@/app/(backoffice)/ops/orders/[orderNo]/page';
import { useSessionStore } from '@/features/auth/stores/session-store';
import { setAccessToken } from '@/lib/api';
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';

const navigation = vi.hoisted(() => ({
  search: '',
  orderNo: 'ORD-261022-0003',
  router: { replace: vi.fn(), push: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ orderNo: navigation.orderNo }),
  useSearchParams: () => new URLSearchParams(navigation.search),
  useRouter: () => navigation.router,
}));
const summary = {
  orderNo: 'ORD-261022-0003',
  status: 'REVIEWING',
  paymentStatus: 'UNPAID',
  chargeAmount: 29700,
  itemsCount: 2,
  requestedDueDate: null,
  remakeCount: 0,
  createdAt: '2026-10-22T01:00:00.000Z',
};
const user = {
  publicId: 'usr-test',
  email: 'operator@example.invalid',
  role: 'OPERATOR' as const,
  name: null,
  phone: null,
};
const advance = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  setAccessToken('test-token');
  useSessionStore.setState({ status: 'authenticated', user });
  navigation.search = '';
  navigation.orderNo = summary.orderNo;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('운영자 주문 상세 진입', () => {
  it('상세 API로 요약을 조회하고 기존 필터·페이지로 복귀한다', async () => {
    navigation.search = new URLSearchParams({
      returnTo: '/ops/orders?status=ALL&due=ALL&email=ap&page=2',
    }).toString();
    const calls = fakeBackend({
      [`GET /api/v1/orders/${summary.orderNo}`]: () => json(200, summary),
    });
    render(<OpsOrderEntryPage />);
    await advance();
    expect(screen.getByRole('heading', { name: '주문 상세' })).toBeTruthy();
    expect(
      screen.getByRole('region', { name: '주문 요약' }).textContent,
    ).toContain('29,700원');
    expect(
      screen.getByRole('link', { name: '주문 목록으로' }).getAttribute('href'),
    ).toBe('/ops/orders?status=ALL&due=ALL&email=ap&page=2');
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('GET');
  });

  it('없는 주문과 조회 오류를 안내하고 실패한 주문을 다시 조회한다', async () => {
    let response = apiError(500, 'INTERNAL_SERVER_ERROR');
    fakeBackend({ [`GET /api/v1/orders/${summary.orderNo}`]: () => response });
    render(<OpsOrderEntryPage />);
    await advance();
    expect(screen.getByRole('alert').textContent).toContain(
      '불러오지 못했습니다',
    );
    response = apiError(404, 'NOT_FOUND');
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await advance();
    expect(screen.getByRole('alert').textContent).toBe(
      '주문을 찾을 수 없습니다.',
    );
  });

  it.each(['OPERATOR', 'ADMIN'] as const)(
    '%s가 목록에 접근할 수 있다',
    async (role) => {
      useSessionStore.setState({
        status: 'authenticated',
        user: { ...user, role },
      });
      const calls = fakeBackend({
        'GET /api/v1/orders': () =>
          json(200, { items: [], total: 0, page: 1, size: 20 }),
      });
      render(<OpsOrdersPage />);
      await advance();
      expect(screen.getByRole('heading', { name: '주문 관리' })).toBeTruthy();
      expect(calls).toHaveLength(1);
    },
  );

  it.each([OpsOrdersPage, OpsOrderEntryPage])(
    '고객·비회원·인증 복원 중에는 주문 API를 호출하지 않는다',
    async (Page) => {
      const fetch = vi.fn();
      vi.stubGlobal('fetch', fetch);
      useSessionStore.setState({ status: 'loading', user: null });
      const view = render(<Page />);
      await advance();
      expect(screen.queryByRole('heading')).toBeNull();
      act(() =>
        useSessionStore.setState({
          status: 'authenticated',
          user: { ...user, role: 'CUSTOMER' },
        }),
      );
      await advance();
      expect(navigation.router.replace).toHaveBeenCalledWith('/quote/new');
      act(() => useSessionStore.setState({ status: 'guest', user: null }));
      await advance();
      expect(navigation.router.replace).toHaveBeenCalledWith(
        expect.stringMatching(/^\/login\?next=/),
      );
      expect(fetch).not.toHaveBeenCalled();
      view.unmount();
    },
  );
});
