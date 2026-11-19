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
  paymentDueDate: '2026-10-27',
  paymentOverdue: false,
  chargeAmount: 29700,
  currency: 'KRW',
  itemsCount: 2,
  requestedDueDate: '2026-10-30',
  remakeCount: 0,
  createdAt: '2026-10-22T01:00:00.000Z',
  firstFileName: 'fixture-0.stl',
  totalQuantity: 20,
  expectedDueDate: '2026-10-29',
  shippedAt: null,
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

describe('운영자 주문 목록 · 좁은 화면', () => {
  const refundPending: OrderSummary = {
    ...sample,
    orderNo: 'ORD-261022-0009',
    status: 'CANCELLED',
    paymentStatus: 'REFUND_REQUESTED',
    requestedDueDate: null,
    expectedDueDate: null,
    remakeCount: 2,
  };
  // 비워 두고 주문한 진행 중 주문: 서버가 계산한 예상 납기를 기본 납기로 보인다 (5차 QA)
  const undated: OrderSummary = {
    ...sample,
    orderNo: 'ORD-261022-0010',
    requestedDueDate: null,
    expectedDueDate: '2026-10-29',
  };

  async function renderList() {
    fakeBackend({
      'GET /api/v1/orders': () =>
        json(200, page([sample, refundPending, undated])),
    });
    render(<OpsOrderList />);
    await advance();
  }

  it('같은 주문을 표와 카드로 모두 그리고, 폭에 따라 하나만 보이게 한다', async () => {
    await renderList();
    const cards = screen.getByRole('list', { name: '운영자 주문 목록' });
    const table = screen.getByRole('table', { name: '운영자 주문 목록' });
    expect(within(cards).getAllByRole('listitem')).toHaveLength(3);
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    // 표는 휴대폰에서 숨기고(max-md:hidden), 카드는 md 이상에서 숨긴다(md:hidden)
    expect(cards.className).toContain('md:hidden');
    expect(table.closest('[class*="max-md:hidden"]')).not.toBeNull();
  });

  it('카드는 표와 같은 주문 상세 주소로 가고 핵심 값을 한 장에 담는다', async () => {
    await renderList();
    const [card, refundCard, undatedCard] = within(
      screen.getByRole('list', { name: '운영자 주문 목록' }),
    ).getAllByRole('listitem');
    const link = within(card!).getByRole('link', { name: sample.orderNo });
    expect(link.getAttribute('href')).toBe(
      within(screen.getByRole('table', { name: '운영자 주문 목록' }))
        .getByRole('link', { name: sample.orderNo })
        .getAttribute('href'),
    );
    expect(card!.textContent).toContain('29,700원');
    expect(card!.textContent).toContain('REVIEWING');
    expect(card!.textContent).toContain('UNPAID');
    expect(card!.textContent).toContain('품목 2건 · 재제작 0회');
    expect(card!.textContent).toContain('희망 납기 2026-10-30');
    expect(card!.textContent).toContain('접수 2026-10-22 10:00');
    // 금액은 칸 이름이 없어 화면 읽기 프로그램에 무엇인지 함께 읽힌다
    expect(within(card!).getByText('청구 금액')).toBeTruthy();
    // 카드 어디를 눌러도 가도록 링크가 카드를 덮는다
    expect(link.className).toContain('after:absolute');
    expect(card!.className).toContain('relative');

    expect(refundCard!.textContent).toContain('환불 대기');
    expect(refundCard!.textContent).toContain('희망 납기 미입력');
    expect(undatedCard!.textContent).toContain(
      '희망 납기 2026-10-29 (기본 납기)',
    );
    expect(refundCard!.textContent).toContain('재제작 2회');
  });

  it('옆으로 미는 표 상자는 이름이 있고 키보드로 포커스를 받아 밀 수 있다', async () => {
    await renderList();
    const box = screen.getByRole('region', { name: '운영자 주문 목록 표' });
    expect(box.getAttribute('tabindex')).toBe('0');
    expect(box.className).toContain('overflow-x-auto');
    expect(within(box).getByRole('table')).toBeTruthy();
    box.focus();
    expect(document.activeElement).toBe(box);
  });
});

describe('운영자 주문 목록', () => {
  it('샘플 응답의 요약·KST 접수일·상태 코드와 주문번호 링크를 표시한다', async () => {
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
    ).toBe(
      '/backoffice/ops/orders/ORD-261022-0003?returnTo=%2Fbackoffice%2Fops%2Forders',
    );
    // 상세 열은 없다. 주문번호 링크 하나로 연다
    expect(
      within(table).queryByRole('columnheader', { name: '상세' }),
    ).toBeNull();
    expect(within(table).getAllByRole('link')).toHaveLength(1);
    expect(
      within(table).getByRole('columnheader', { name: '청구 금액' }),
    ).toBeTruthy();
    expect(
      within(table).getByRole('columnheader', { name: '접수일' }),
    ).toBeTruthy();
    expect(table.getAttribute('aria-describedby')).toBe(
      screen.getByText('청구 금액은 VAT 포함, 접수일은 한국 시간이에요.').id,
    );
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
              // 반려된 주문은 서버가 예상 납기를 주지 않는다
              expectedDueDate: null,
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
    ).toBe(
      '/backoffice/ops/orders?status=ALL&paymentStatus=REFUND_REQUESTED&due=ALL',
    );
  });

  it('페이지·상세 링크에 조건을 보존하고 뒤로 가기 때 주소의 조건을 복원한다', async () => {
    navigation.search = 'status=SHIPPED&due=ALL&q=0003&email=ap&page=2';
    fakeBackend({ 'GET /api/v1/orders': () => json(200, page([sample], 61)) });
    const view = render(<OpsOrderList />);
    await advance();
    expect(
      screen.getByRole('link', { name: '다음 페이지' }).getAttribute('href'),
    ).toBe(
      '/backoffice/ops/orders?status=SHIPPED&due=ALL&q=0003&email=ap&page=3',
    );
    const detail = within(screen.getByRole('table'))
      .getByRole('link', { name: sample.orderNo })
      .getAttribute('href')!;
    expect(queryOf(detail).get('returnTo')).toBe(
      '/backoffice/ops/orders?status=SHIPPED&due=ALL&q=0003&email=ap&page=2',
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
      '불러오지 못했어요',
    );
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await advance();
    expect(calls[0].path).toBe(calls[1].path);
    expect(screen.getByText('이 페이지에는 주문이 없어요.')).toBeTruthy();
    expect(
      screen.getByRole('link', { name: '첫 페이지' }).getAttribute('href'),
    ).toBe('/backoffice/ops/orders?status=ALL&due=ALL&email=ap');
    expect(screen.queryByRole('table')).toBeNull();
  });

  describe('주소 반영', () => {
    const field = (label: string) =>
      screen.getByLabelText(label) as HTMLInputElement;

    it('내가 보낸 주소가 늦게 도착해도 그 사이에 입력한 값을 덮어쓰지 않는다', async () => {
      fakeBackend({ 'GET /api/v1/orders': () => json(200, page()) });
      const view = render(<OpsOrderList />);
      await advance();
      fireEvent.change(field('주문·품목 번호'), { target: { value: '00' } });
      await advance();
      expect(navigation.router.replace).toHaveBeenLastCalledWith(
        '/backoffice/ops/orders?q=00',
        { scroll: false },
      );
      // 주소가 바뀌기 전에 다음 글자를 입력하고, 그 뒤에 이전 주소가 도착한다
      fireEvent.change(field('주문·품목 번호'), { target: { value: '001' } });
      navigation.search = 'q=00';
      view.rerender(<OpsOrderList />);
      expect(field('주문·품목 번호').value).toBe('001');
      // 도착한 주소 때문에 기다리던 반영이 취소되지 않고, 계속 입력해도 값이 남는다
      await advance();
      expect(navigation.router.replace).toHaveBeenLastCalledWith(
        '/backoffice/ops/orders?q=001',
        { scroll: false },
      );
      fireEvent.change(field('주문·품목 번호'), { target: { value: '0012' } });
      navigation.search = 'q=001';
      view.rerender(<OpsOrderList />);
      expect(field('주문·품목 번호').value).toBe('0012');
      await advance();
      navigation.search = 'q=0012';
      view.rerender(<OpsOrderList />);
      expect(field('주문·품목 번호').value).toBe('0012');
    });

    it('정리된 이메일 주소가 돌아와도 입력 칸의 글자를 바꾸지 않는다', async () => {
      fakeBackend({ 'GET /api/v1/orders': () => json(200, page()) });
      const view = render(<OpsOrderList />);
      await advance();
      fireEvent.change(field('고객 이메일'), { target: { value: 'Ap ' } });
      await advance();
      expect(navigation.router.replace).toHaveBeenLastCalledWith(
        '/backoffice/ops/orders?email=ap',
        { scroll: false },
      );
      navigation.search = 'email=ap';
      view.rerender(<OpsOrderList />);
      expect(field('고객 이메일').value).toBe('Ap ');
    });

    it('뒤로 가기·바로가기처럼 밖에서 바뀐 주소는 이전에 보낸 주소와 같아도 다시 읽는다', async () => {
      fakeBackend({ 'GET /api/v1/orders': () => json(200, page()) });
      const view = render(<OpsOrderList />);
      await advance();
      fireEvent.change(field('주문·품목 번호'), { target: { value: '00' } });
      await advance();
      navigation.search = 'q=00';
      view.rerender(<OpsOrderList />);
      navigation.search = '';
      view.rerender(<OpsOrderList />);
      expect(field('주문·품목 번호').value).toBe('');
      navigation.search = 'q=00';
      view.rerender(<OpsOrderList />);
      expect(field('주문·품목 번호').value).toBe('00');
    });

    it('입력 뒤 300ms 안에 밖에서 주소가 바뀌면 기다리던 주소 반영을 취소한다', async () => {
      fakeBackend({ 'GET /api/v1/orders': () => json(200, page()) });
      const view = render(<OpsOrderList />);
      await advance();
      fireEvent.change(field('주문·품목 번호'), { target: { value: '00' } });
      await advance(100);
      navigation.search = 'status=ALL&due=OVERDUE';
      view.rerender(<OpsOrderList />);
      await advance();
      expect(navigation.router.replace).not.toHaveBeenCalled();
      expect(field('주문·품목 번호').value).toBe('');
    });
  });
});
