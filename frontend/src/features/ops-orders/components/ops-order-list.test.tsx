// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrderSummary } from '@/features/orders/api/order-list-api';
import { setAccessToken } from '@/lib/api';
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';
import { OpsOrderList } from './ops-order-list';

const navigation = vi.hoisted(() => ({
  search: '',
  router: { replace: vi.fn(), push: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(navigation.search),
  useRouter: () => navigation.router,
}));

// docs/order-api-guide.md의 회원 목록 샘플 응답. 상세 필드나 고객 연락처를 추가하지 않는다.
const sample: OrderSummary = {
  orderNo: 'ORD-261022-0003',
  status: 'REVIEWING',
  paymentStatus: 'UNPAID',
  chargeAmount: 29700,
  currency: 'KRW',
  itemsCount: 2,
  requestedDueDate: '2026-10-30',
  remakeCount: 0,
  createdAt: '2026-10-22T01:00:00.000Z',
};
const page = (items = [sample], total = items.length) => ({
  items,
  page: 1,
  size: 20,
  total,
});
const advance = async (time = 300) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(time);
  });
};
const queryOf = (path: string) =>
  new URL(path, 'https://orders.invalid').searchParams;

beforeEach(() => {
  vi.useFakeTimers();
  setAccessToken('test-token');
  navigation.search = '';
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('운영자 주문 목록', () => {
  it('샘플 응답의 요약·KST 접수일·상태 코드와 상세 링크를 표시한다', async () => {
    const calls = fakeBackend({
      'GET /api/v1/orders': () => json(200, page()),
    });
    render(<OpsOrderList />);
    expect(screen.getByRole('status').textContent).toContain('불러오는 중');
    await advance();
    const table = screen.getByRole('table', { name: '운영자 주문 목록' });
    expect(table.textContent).toContain('29,700원');
    expect(table.textContent).toContain('REVIEWING');
    expect(table.textContent).toContain('UNPAID');
    expect(table.textContent).toContain('2026-10-22 10:00');
    expect(table.textContent).toContain('2026-10-30');
    expect(table.textContent).toContain('2건');
    expect(table.textContent).toContain('0회');
    expect(
      within(table)
        .getByRole('link', { name: sample.orderNo })
        .getAttribute('href'),
    ).toBe('/ops/orders/ORD-261022-0003?returnTo=%2Fops%2Forders');
    expect(
      within(table).getByRole('link', { name: `${sample.orderNo} 상세` }),
    ).toBeTruthy();
    expect(calls[0].headers.get('Authorization')).toBe('Bearer test-token');
    expect(queryOf(calls[0].path).get('status')).toBeNull();
    expect(queryOf(calls[0].path).get('due')).toBe('UPCOMING');
  });

  it('검색·결제·상태·기간·납기를 AND 조건으로 보내고 페이지는 1로 되돌린다', async () => {
    navigation.search = 'page=3';
    const calls = fakeBackend({
      'GET /api/v1/orders': () => json(200, page()),
    });
    render(<OpsOrderList />);
    await advance();
    fireEvent.change(screen.getByLabelText('주문 상태'), {
      target: { value: 'SHIPPED' },
    });
    fireEvent.change(screen.getByLabelText('결제 상태'), {
      target: { value: 'PAID' },
    });
    fireEvent.change(screen.getByLabelText('희망 납기'), {
      target: { value: 'ALL' },
    });
    fireEvent.change(screen.getByLabelText('주문일 시작'), {
      target: { value: '2026-10-01' },
    });
    fireEvent.change(screen.getByLabelText('주문일 종료'), {
      target: { value: '2026-10-31' },
    });
    fireEvent.change(screen.getByLabelText('주문·품목 번호'), {
      target: { value: ' 0003 ' },
    });
    fireEvent.change(screen.getByLabelText('고객 이메일'), {
      target: { value: ' AP+_%! ' },
    });
    await advance();
    expect(calls).toHaveLength(2);
    expect(Object.fromEntries(queryOf(calls[1].path))).toEqual({
      status: 'SHIPPED',
      paymentStatus: 'PAID',
      due: 'ALL',
      from: '2026-10-01',
      to: '2026-10-31',
      q: '0003',
      email: 'ap+_%!',
      page: '1',
      size: '20',
    });
    expect(navigation.router.replace).toHaveBeenLastCalledWith(
      expect.stringContaining('email=ap%2B_%25%21'),
      { scroll: false },
    );
  });

  it('환불 선택은 취소·반려와 과거 납기를 포함하며 두 주문 모두 환불 대기로 표시한다', async () => {
    const calls = fakeBackend({
      'GET /api/v1/orders': () =>
        json(
          200,
          page([
            {
              ...sample,
              status: 'CANCELLED',
              paymentStatus: 'REFUND_REQUESTED',
            },
            {
              ...sample,
              orderNo: 'ORD-261021-0002',
              status: 'REJECTED',
              paymentStatus: 'REFUND_REQUESTED',
              requestedDueDate: null,
            },
          ]),
        ),
    });
    render(<OpsOrderList />);
    fireEvent.change(screen.getByLabelText('결제 상태'), {
      target: { value: 'REFUND_REQUESTED' },
    });
    await advance();
    expect(Object.fromEntries(queryOf(calls[0].path))).toMatchObject({
      status: 'ALL',
      due: 'ALL',
      paymentStatus: 'REFUND_REQUESTED',
    });
    const table = screen.getByRole('table');
    expect(within(table).getAllByText('환불 대기')).toHaveLength(2);
    expect(within(table).getAllByText('REFUND_REQUESTED')).toHaveLength(2);
    expect(table.textContent).toContain('CANCELLED');
    expect(table.textContent).toContain('REJECTED');
    expect(table.textContent).toContain('미입력');
    expect(
      screen.getByRole('link', { name: '환불 대기' }).getAttribute('href'),
    ).toBe('/ops/orders?status=ALL&paymentStatus=REFUND_REQUESTED&due=ALL');
  });

  it('페이지·상세 링크에 조건을 보존하고 뒤로 가기 때 주소의 조건을 복원한다', async () => {
    navigation.search = 'status=SHIPPED&due=ALL&q=0003&email=ap&page=2';
    fakeBackend({ 'GET /api/v1/orders': () => json(200, page([sample], 61)) });
    const view = render(<OpsOrderList />);
    await advance();
    expect(
      screen.getByRole('link', { name: '다음 페이지' }).getAttribute('href'),
    ).toBe('/ops/orders?status=SHIPPED&due=ALL&q=0003&email=ap&page=3');
    const detail = within(screen.getByRole('table'))
      .getByRole('link', { name: sample.orderNo })
      .getAttribute('href')!;
    expect(queryOf(detail).get('returnTo')).toBe(
      '/ops/orders?status=SHIPPED&due=ALL&q=0003&email=ap&page=2',
    );
    navigation.search = 'status=ALL&due=OVERDUE&page=1';
    view.rerender(<OpsOrderList />);
    await advance();
    expect(
      (screen.getByLabelText('주문 상태') as HTMLSelectElement).value,
    ).toBe('ALL');
    expect(
      (screen.getByLabelText('고객 이메일') as HTMLInputElement).value,
    ).toBe('');
  });

  it('입력을 300ms 기다리고 이전 응답이 늦게 와도 최신 결과만 남긴다', async () => {
    const pending: {
      resolve: (response: Response) => void;
      signal: AbortSignal;
    }[] = [];
    vi.stubGlobal(
      'fetch',
      (_input: string, init: RequestInit) =>
        new Promise<Response>((resolve) =>
          pending.push({ resolve, signal: init.signal as AbortSignal }),
        ),
    );
    const view = render(<OpsOrderList />);
    await advance();
    fireEvent.change(screen.getByLabelText('고객 이메일'), {
      target: { value: 'a' },
    });
    expect(pending[0].signal.aborted).toBe(true);
    await advance(150);
    fireEvent.change(screen.getByLabelText('고객 이메일'), {
      target: { value: 'ap' },
    });
    await advance(299);
    expect(pending).toHaveLength(1);
    await advance(1);
    expect(pending).toHaveLength(2);
    await act(async () =>
      pending[1].resolve(json(200, page([{ ...sample, orderNo: 'ORD-NEW' }]))),
    );
    await act(async () =>
      pending[0].resolve(json(200, page([{ ...sample, orderNo: 'ORD-OLD' }]))),
    );
    expect(screen.getByRole('table').textContent).toContain('ORD-NEW');
    expect(screen.getByRole('table').textContent).not.toContain('ORD-OLD');
    fireEvent.change(screen.getByLabelText('고객 이메일'), {
      target: { value: 'appr' },
    });
    await advance();
    view.unmount();
    expect(pending[2].signal.aborted).toBe(true);
    await act(async () =>
      pending[2].resolve(apiError(500, 'INTERNAL_SERVER_ERROR')),
    );
  });

  it('이메일 내부 공백·역전 기간을 차단하고 수정·검색 초기화 뒤 조회한다', async () => {
    const calls = fakeBackend({
      'GET /api/v1/orders': () => json(200, page()),
    });
    render(<OpsOrderList />);
    fireEvent.change(screen.getByLabelText('고객 이메일'), {
      target: { value: 'ap ple' },
    });
    await advance();
    expect(calls).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toContain('공백 없이');
    fireEvent.change(screen.getByLabelText('고객 이메일'), {
      target: { value: '' },
    });
    fireEvent.change(screen.getByLabelText('주문일 시작'), {
      target: { value: '2026-11-03' },
    });
    fireEvent.change(screen.getByLabelText('주문일 종료'), {
      target: { value: '2026-11-02' },
    });
    await advance();
    expect(calls).toHaveLength(0);
    fireEvent.change(screen.getByLabelText('주문일 종료'), {
      target: { value: '2026-11-03' },
    });
    await advance();
    expect(calls).toHaveLength(1);
    expect(queryOf(calls[0].path).has('email')).toBe(false);
  });

  it('조회 실패 후 같은 조건으로 재시도하며 빈 목록과 범위를 벗어난 페이지를 안내한다', async () => {
    navigation.search = 'status=ALL&due=ALL&email=ap&page=4';
    let fail = true;
    const calls = fakeBackend({
      'GET /api/v1/orders': () =>
        fail ? apiError(500, 'INTERNAL_SERVER_ERROR') : json(200, page([], 21)),
    });
    render(<OpsOrderList />);
    await advance();
    expect(screen.getByRole('alert').textContent).toContain(
      '불러오지 못했습니다',
    );
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await advance();
    expect(calls[0].path).toBe(calls[1].path);
    expect(screen.getByText('이 페이지에는 주문이 없습니다.')).toBeTruthy();
    expect(
      screen.getByRole('link', { name: '첫 페이지' }).getAttribute('href'),
    ).toBe('/ops/orders?status=ALL&due=ALL&email=ap');
    expect(screen.queryByRole('table')).toBeNull();
  });
});
