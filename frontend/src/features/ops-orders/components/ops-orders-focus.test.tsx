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
import {
  CATALOG,
  orderDetail,
  orderPayment,
} from '@/features/orders/utils/test-order';
import { statusEvent } from '@/features/order-timeline/utils/test-status-events';
import { setAccessToken } from '@/lib/api';
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';

/**
 * 키보드 · 화면 읽기 프로그램 사용자가 처리 뒤에 길을 잃지 않는지 (ui-rules 10.2).
 * 처리에 성공하면 눌렀던 버튼이 사라지는 곳이 많아서, 대화상자가 닫힐 때 포커스가 body로 빠지면 안 된다.
 * 지금 어디인지 알리는 결과 안내(role="status")로 옮겨야 하고, 그냥 취소하면 눌렀던 버튼으로 돌아와야 한다.
 */

const navigation = vi.hoisted(() => ({ orderNo: 'ORD-261020-0003' }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ orderNo: navigation.orderNo }),
  useSearchParams: () => new URLSearchParams(),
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
const charged = (patch: Partial<OrderDetail['remakeCharge']> = {}) => ({
  totalKrw: 30_000,
  vatKrw: 3_000,
  paidKrw: 0,
  pending: true,
  dueDate: '2026-11-20',
  ...patch,
});

type State = { order: OrderDetail; payments: OrderPayment[] };
type Post = (state: State) => Response;

/** 쓰기 요청이 성공하면 state(주문 · 결제 내역)가 바뀌어 다시 받은 화면이 달라지는 가짜 백엔드 */
function setup(
  initial: Partial<OrderDetail>,
  payments: OrderPayment[],
  posts: Record<string, Post>,
) {
  const state: State = {
    order: orderDetail({ customer, ...initial }),
    payments,
  };
  fakeBackend({
    [`GET ${PATH}`]: () => json(200, state.order),
    [`GET ${PATH}/status-events`]: () => pageBody([statusEvent(1)]),
    [`GET ${PATH}/payments`]: () => pageBody(state.payments),
    'GET /api/v1/materials': () => json(200, CATALOG.materials),
    'GET /api/v1/finishes': () => json(200, CATALOG.finishes),
    ...Object.fromEntries(
      Object.entries(posts).map(([route, post]) => [
        `POST ${PATH}${route}`,
        () => post(state),
      ]),
    ),
  });
  return state;
}

beforeEach(() => {
  setAccessToken('test-token');
  navigation.orderNo = ORDER_NO;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
async function loaded() {
  render(<OpsOrderDetailPage />);
  await screen.findByRole('region', { name: '주문 요약' });
  await settle();
}
/** 키보드로 버튼에 가서 누른다(포커스를 두고 연다) */
async function openWithKeyboard(trigger: string, dialogName: string) {
  const button = screen.getByRole('button', { name: trigger });
  button.focus();
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  return screen.findByRole('dialog', { name: dialogName });
}
const fill = (box: HTMLElement, label: string | RegExp, value: string) =>
  fireEvent.change(within(box).getByLabelText(label), { target: { value } });
const press = (box: HTMLElement, name: string) =>
  fireEvent.click(within(box).getByRole('button', { name }));
/** 포커스가 결과 안내(role="status") 위에 있다 */
async function expectFocusOnStatus(text: string | RegExp) {
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const status = await screen.findByText(text);
  await waitFor(() => expect(document.activeElement).toBe(status));
  expect(status.getAttribute('role')).toBe('status');
}

const PAID_AMOUNT = '1821160';
const confirmedBody = {
  orderNo: ORDER_NO,
  status: 'RECEIVED',
  paymentStatus: 'PAID',
  currency: 'KRW',
  amountKrw: 1_821_160,
  method: '계좌이체',
  paidAt: '2026-10-21T02:10:00.000Z',
  confirmedAt: '2026-10-21T02:12:30.000Z',
};

describe('처리에 성공하면 포커스가 결과 안내로 간다', () => {
  it('입금 확인', async () => {
    setup({ status: 'RECEIVED', paymentStatus: 'UNPAID' }, [], {
      '/payments/confirm': (state) => {
        state.order = { ...state.order, paymentStatus: 'PAID' };
        state.payments = [orderPayment()];
        return json(201, confirmedBody);
      },
    });
    await loaded();
    const box = await openWithKeyboard('입금 확인', '입금을 확인할까요?');
    fill(box, '입금액 (원)', PAID_AMOUNT);
    press(box, '입금 확인하기');

    await expectFocusOnStatus('1,821,160원 입금을 확인했어요.');
  });

  it('재제작 추가 청구 입금 확인', async () => {
    setup(
      {
        status: 'QUEUED',
        paymentStatus: 'PAID',
        remakeCount: 1,
        remakeCharge: charged(),
      },
      [orderPayment()],
      {
        '/payments/confirm': (state) => {
          state.order = {
            ...state.order,
            remakeCharge: charged({ paidKrw: 33_000, pending: false }),
          };
          state.payments = [
            ...state.payments,
            orderPayment({ purpose: 'REMAKE', amountKrw: 33_000 }),
          ];
          return json(201, { ...confirmedBody, amountKrw: 33_000 });
        },
      },
    );
    await loaded();
    const box = await openWithKeyboard(
      '추가 청구 입금 확인',
      '추가 청구 입금을 확인할까요?',
    );
    fill(box, '입금액 (원)', '33000');
    press(box, '입금 확인하기');

    await expectFocusOnStatus('33,000원 추가 청구 입금을 확인했어요.');
  });

  it('환불 완료 기록', async () => {
    setup(
      { status: 'CANCELLED', paymentStatus: 'REFUND_REQUESTED' },
      [orderPayment()],
      {
        '/payments/refund-complete': (state) => {
          state.order = { ...state.order, paymentStatus: 'REFUNDED' };
          state.payments = [
            ...state.payments,
            orderPayment({ kind: 'REFUND' }),
          ];
          return json(201, {
            ...confirmedBody,
            status: 'CANCELLED',
            paymentStatus: 'REFUNDED',
            refundedAt: '2026-10-23T02:30:00.000Z',
          });
        },
      },
    );
    await loaded();
    const box = await openWithKeyboard(
      '환불 완료 기록',
      '환불 완료를 기록할까요?',
    );
    fill(box, '환불액 (원)', PAID_AMOUNT);
    press(box, '환불 완료 기록하기');

    await expectFocusOnStatus('1,821,160원 환불 완료를 기록했어요.');
  });

  it('재제작으로 되돌리기', async () => {
    setup({ status: 'PRINTING', paymentStatus: 'PAID' }, [orderPayment()], {
      '/status-events': (state) => {
        state.order = { ...state.order, status: 'QUEUED', remakeCount: 1 };
        return json(201, {
          seq: 3,
          fromStatus: 'PRINTING',
          toStatus: 'QUEUED',
          applied: true,
          recordedAt: '2026-11-09T05:00:00Z',
        });
      },
    });
    await loaded();
    const box = await openWithKeyboard(
      '재제작으로 되돌리기',
      '재제작으로 되돌릴까요?',
    );
    fill(box, /되돌림 사유/, '층 분리 불량');
    fireEvent.click(within(box).getByLabelText(/회사 귀책/));
    press(box, '재제작으로 되돌리기');

    await expectFocusOnStatus(/재제작으로 되돌렸어요/);
  });

  it('상태 전환(검토 시작)은 이미 결과 안내로 간다', async () => {
    setup({ status: 'RECEIVED', paymentStatus: 'UNPAID' }, [], {
      '/status-events': (state) => {
        state.order = { ...state.order, status: 'REVIEWING' };
        return json(201, {
          seq: 2,
          fromStatus: 'RECEIVED',
          toStatus: 'REVIEWING',
          applied: true,
          recordedAt: '2026-11-09T05:00:00Z',
        });
      },
    });
    await loaded();
    const box = await openWithKeyboard('검토 시작', '검토를 시작할까요?');
    press(box, '검토 시작하기');

    await expectFocusOnStatus('검토를 시작했어요.');
  });
});

describe('서버가 이미 처리했다고 해서 닫힐 때도 결과 안내로 간다', () => {
  it('입금 확인: 이미 확인된 주문(409)', async () => {
    setup({ status: 'RECEIVED', paymentStatus: 'UNPAID' }, [], {
      '/payments/confirm': (state) => {
        state.order = { ...state.order, paymentStatus: 'PAID' };
        state.payments = [orderPayment()];
        return apiError(409, 'PAYMENT_ALREADY_CONFIRMED');
      },
    });
    await loaded();
    const box = await openWithKeyboard('입금 확인', '입금을 확인할까요?');
    fill(box, '입금액 (원)', PAID_AMOUNT);
    press(box, '입금 확인하기');

    await expectFocusOnStatus(
      '이미 입금이 확인된 주문이에요. 최신 내용을 불러왔어요.',
    );
  });
});

describe('그냥 취소하면 눌렀던 버튼으로 돌아온다', () => {
  it.each<[string, Partial<OrderDetail>, OrderPayment[], string, string]>([
    [
      '입금 확인',
      { status: 'RECEIVED', paymentStatus: 'UNPAID' },
      [],
      '입금 확인',
      '입금을 확인할까요?',
    ],
    [
      '추가 청구 입금 확인',
      {
        status: 'QUEUED',
        paymentStatus: 'PAID',
        remakeCount: 1,
        remakeCharge: charged(),
      },
      [orderPayment()],
      '추가 청구 입금 확인',
      '추가 청구 입금을 확인할까요?',
    ],
    [
      '환불 완료 기록',
      { status: 'CANCELLED', paymentStatus: 'REFUND_REQUESTED' },
      [orderPayment()],
      '환불 완료 기록',
      '환불 완료를 기록할까요?',
    ],
    [
      '재제작으로 되돌리기',
      { status: 'PRINTING', paymentStatus: 'PAID' },
      [orderPayment()],
      '재제작으로 되돌리기',
      '재제작으로 되돌릴까요?',
    ],
  ])('%s', async (_name, initial, payments, trigger, dialogName) => {
    setup(initial, payments, {});
    await loaded();
    const button = screen.getByRole('button', { name: trigger });
    const box = await openWithKeyboard(trigger, dialogName);
    press(box, '취소');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
  });
});
