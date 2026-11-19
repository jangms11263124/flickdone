// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpsOrderDetailPage from '@/app/backoffice/(console)/ops/orders/[orderNo]/page';
import type {
  OrderDetail,
  OrderPayment,
} from '@/features/orders/api/order-detail-api';
import type { OrderSummary } from '@/features/orders/api/order-list-api';
import {
  CATALOG,
  orderDetail,
  orderPayment,
} from '@/features/orders/utils/test-order';
import { statusEvent } from '@/features/order-timeline/utils/test-status-events';
import { setAccessToken } from '@/lib/api';
import { fakeBackend, json } from '@/lib/api/test-backend';
import { expectNoAxeViolations } from '@/lib/test-axe';
import { OpsOrderList } from './ops-order-list';

const navigation = vi.hoisted(() => ({
  orderNo: 'ORD-261020-0003',
  search: '',
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ orderNo: navigation.orderNo }),
  useSearchParams: () => new URLSearchParams(navigation.search),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

const ORDER_NO = 'ORD-261020-0003';
const PATH = `/api/v1/orders/${ORDER_NO}`;
const customer = {
  publicId: 'c0ffee00-0000-4000-8000-000000000001',
  name: '김고객',
  email: 'kim@example.com',
  phone: '010-1234-5678',
};
const pageBody = <T,>(items: T[]) =>
  json(200, { items, page: 1, size: 100, total: items.length });

/** 운영 주문 상세를 주어진 주문 · 결제 내역으로 그린다 (쓰기 요청은 쓰지 않는다) */
async function renderDetail(
  patch: Partial<OrderDetail>,
  payments: OrderPayment[] = [],
) {
  fakeBackend({
    [`GET ${PATH}`]: () => json(200, orderDetail({ customer, ...patch })),
    [`GET ${PATH}/status-events`]: () => pageBody([statusEvent(1)]),
    [`GET ${PATH}/payments`]: () => pageBody(payments),
    'GET /api/v1/materials': () => json(200, CATALOG.materials),
    'GET /api/v1/finishes': () => json(200, CATALOG.finishes),
  });
  render(<OpsOrderDetailPage />);
  await screen.findByRole('region', { name: '주문 요약' });
  // 결제 내역까지 받아야 버튼이 정해진다
  await waitFor(() =>
    expect(
      screen.queryByText('결제 내역을 불러오는 중이에요') ??
        screen.queryByRole('status', { name: /불러오는 중/ }),
    ).toBeNull(),
  );
  await new Promise((resolve) => setTimeout(resolve, 30));
}

const REMAKE_PENDING = {
  totalKrw: 30_000,
  vatKrw: 3_000,
  paidKrw: 0,
  pending: true,
  dueDate: '2026-11-20',
};

beforeEach(() => {
  setAccessToken('test-token');
  navigation.orderNo = ORDER_NO;
  navigation.search = '';
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('운영 주문 상세 접근성 (axe)', () => {
  it.each<[string, Partial<OrderDetail>, OrderPayment[]]>([
    ['접수 · 결제 전', { status: 'RECEIVED', paymentStatus: 'UNPAID' }, []],
    [
      '확인 중 · 결제 완료',
      { status: 'REVIEWING', paymentStatus: 'PAID' },
      [orderPayment()],
    ],
    [
      '제작 대기',
      { status: 'QUEUED', paymentStatus: 'PAID' },
      [orderPayment()],
    ],
    [
      '제작 중',
      { status: 'PRINTING', paymentStatus: 'PAID' },
      [orderPayment()],
    ],
    [
      '제작 완료',
      { status: 'COMPLETED', paymentStatus: 'PAID' },
      [orderPayment()],
    ],
    [
      '재제작 추가 청구 미납',
      {
        status: 'QUEUED',
        paymentStatus: 'PAID',
        remakeCount: 1,
        remakeCharge: REMAKE_PENDING,
      },
      [orderPayment()],
    ],
    [
      '취소 · 환불 대기',
      { status: 'CANCELLED', paymentStatus: 'REFUND_REQUESTED' },
      [orderPayment()],
    ],
  ])('%s 화면에 위반이 없다', async (_name, patch, payments) => {
    await renderDetail(patch, payments);
    await expectNoAxeViolations();
  });
});

describe('운영 주문 상세 대화상자 접근성 (axe)', () => {
  const openFrom = async (
    patch: Partial<OrderDetail>,
    payments: OrderPayment[],
    trigger: string,
    dialogName: string,
  ) => {
    await renderDetail(patch, payments);
    fireEvent.click(
      screen
        .getAllByRole('button', { name: trigger })
        .find((button) => !button.closest('[role="dialog"]'))!,
    );
    return screen.findByRole('dialog', { name: dialogName });
  };

  it('입금 확인', async () => {
    await openFrom(
      { status: 'RECEIVED', paymentStatus: 'UNPAID' },
      [],
      '입금 확인',
      '입금을 확인할까요?',
    );
    await expectNoAxeViolations();
  });

  it('입금 확인 · 입력 오류가 보일 때', async () => {
    const box = await openFrom(
      { status: 'RECEIVED', paymentStatus: 'UNPAID' },
      [],
      '입금 확인',
      '입금을 확인할까요?',
    );
    fireEvent.click(within(box).getByRole('button', { name: '입금 확인하기' }));
    expect(box.textContent).toContain('입금액을 입력해주세요.');
    await expectNoAxeViolations();
  });

  it('추가 청구 입금 확인', async () => {
    await openFrom(
      {
        status: 'QUEUED',
        paymentStatus: 'PAID',
        remakeCount: 1,
        remakeCharge: REMAKE_PENDING,
      },
      [orderPayment()],
      '추가 청구 입금 확인',
      '추가 청구 입금을 확인할까요?',
    );
    await expectNoAxeViolations();
  });

  it('환불 완료 기록 · 입력 오류가 보일 때', async () => {
    const box = await openFrom(
      { status: 'CANCELLED', paymentStatus: 'REFUND_REQUESTED' },
      [orderPayment()],
      '환불 완료 기록',
      '환불 완료를 기록할까요?',
    );
    fireEvent.click(within(box).getByRole('button', { name: /기록하기/ }));
    await expectNoAxeViolations();
  });

  it('재제작 되돌림 · 고객 귀책 · 입력 오류가 보일 때', async () => {
    const box = await openFrom(
      { status: 'PRINTING', paymentStatus: 'PAID' },
      [orderPayment()],
      '재제작으로 되돌리기',
      '재제작으로 되돌릴까요?',
    );
    fireEvent.click(within(box).getByLabelText(/고객 귀책/));
    fireEvent.click(
      within(box).getByRole('button', { name: '재제작으로 되돌리기' }),
    );
    expect(box.textContent).toContain('되돌림 사유를 입력해주세요.');
    await expectNoAxeViolations();
  });

  it('상태 전환 확인(검토 시작)', async () => {
    await openFrom(
      { status: 'RECEIVED', paymentStatus: 'UNPAID' },
      [],
      '검토 시작',
      '검토를 시작할까요?',
    );
    await expectNoAxeViolations();
  });

  it('주문 반려 · 사유 오류가 보일 때', async () => {
    const box = await openFrom(
      { status: 'REVIEWING', paymentStatus: 'PAID' },
      [orderPayment()],
      '주문 반려',
      '주문을 반려할까요?',
    );
    fireEvent.click(within(box).getByRole('button', { name: '주문 반려하기' }));
    await expectNoAxeViolations();
  });

  it('주문 취소', async () => {
    await openFrom(
      { status: 'QUEUED', paymentStatus: 'PAID', printingStartedAt: null },
      [orderPayment()],
      '주문 취소',
      '주문을 취소할까요?',
    );
    await expectNoAxeViolations();
  });
});

describe('운영 주문 목록 접근성 (axe)', () => {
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

  it('목록 · 조회 조건', async () => {
    fakeBackend({
      'GET /api/v1/orders': () =>
        json(200, { items: [sample], page: 1, size: 20, total: 1 }),
    });
    render(<OpsOrderList />);
    await screen.findByRole('table', { name: '운영자 주문 목록' });
    await expectNoAxeViolations();
  });

  it('빈 목록', async () => {
    fakeBackend({
      'GET /api/v1/orders': () =>
        json(200, { items: [], page: 1, size: 20, total: 0 }),
    });
    render(<OpsOrderList />);
    await waitFor(() =>
      expect(
        screen.queryByRole('table', { name: '운영자 주문 목록' }),
      ).toBeNull(),
    );
    await new Promise((resolve) => setTimeout(resolve, 400));
    await expectNoAxeViolations();
  });

  it('목록 실패', async () => {
    fakeBackend({
      'GET /api/v1/orders': () => json(500, { error: { code: 'X' } }),
    });
    render(<OpsOrderList />);
    await screen.findByRole('alert', {}, { timeout: 3000 });
    await expectNoAxeViolations();
  });
});
