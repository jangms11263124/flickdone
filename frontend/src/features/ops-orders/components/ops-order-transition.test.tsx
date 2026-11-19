// @vitest-environment jsdom
import {
  act,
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
import { CATALOG, orderDetail } from '@/features/orders/utils/test-order';
import { statusEvent } from '@/features/order-timeline/utils/test-status-events';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
  type BackendCall,
} from '@/lib/api/test-backend';

const navigation = vi.hoisted(() => ({ orderNo: 'ORD-261020-0003' }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ orderNo: navigation.orderNo }),
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

const ORDER_NO = 'ORD-261020-0003';
const PATH = `/api/v1/orders/${ORDER_NO}`;
const CHANGE = `POST ${PATH}/status-events`;
const customer = {
  publicId: 'c0ffee00-0000-4000-8000-000000000001',
  name: '김고객',
  email: 'kim@example.com',
  phone: '010-1234-5678',
};
const order = (patch: Partial<OrderDetail> = {}) =>
  orderDetail({ customer, ...patch });
const pageBody = <T,>(items: T[]) =>
  json(200, { items, page: 1, size: 100, total: items.length });

type State = {
  order: OrderDetail;
  payments: OrderPayment[];
  events?: ReturnType<typeof statusEvent>[];
};
type Change = (call: BackendCall, state: State) => Response | Promise<Response>;

/** 요청한 상태로 바뀌는 가짜 서버 (201 applied) */
const apply: Change = (call, state) => {
  const { toStatus, reason } = call.body as {
    toStatus: OrderDetail['status'];
    reason?: string;
  };
  const fromStatus = state.order.status;
  const endsOrder = toStatus === 'REJECTED' || toStatus === 'CANCELLED';
  state.order = { ...state.order, status: toStatus };
  if (endsOrder && state.order.paymentStatus === 'PAID') {
    state.order.paymentStatus = 'REFUND_REQUESTED';
  }
  state.events = [
    statusEvent(1),
    statusEvent(2, { fromStatus, toStatus, reason: reason ?? null }),
  ];
  return json(201, {
    seq: 2,
    fromStatus,
    toStatus,
    applied: true,
    recordedAt: '2026-11-06T05:00:00Z',
  });
};

function setup(
  initial: Partial<OrderDetail> = {},
  change: Change = apply,
  payments: OrderPayment[] = [],
) {
  const state: State = {
    order: order({
      status: 'RECEIVED',
      paymentStatus: 'UNPAID',
      printingStartedAt: null,
      ...initial,
    }),
    payments,
  };
  const calls = fakeBackend({
    [`GET ${PATH}`]: () => json(200, state.order),
    [`GET ${PATH}/status-events`]: () =>
      pageBody(state.events ?? [statusEvent(1)]),
    [`GET ${PATH}/payments`]: () => pageBody(state.payments),
    'GET /api/v1/materials': () => json(200, CATALOG.materials),
    'GET /api/v1/finishes': () => json(200, CATALOG.finishes),
    [CHANGE]: (call) => change(call, state),
  });
  return { calls, state };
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

const card = () => screen.queryByRole('region', { name: '주문 처리' });
const reviewButton = () =>
  within(card()!).queryByRole('button', { name: '검토 시작' });
const queueButton = () =>
  within(card()!).queryByRole('button', { name: '제작 대기로 전환' });
const posts = (calls: BackendCall[]) =>
  calls.filter((call) => `${call.method} ${call.path}` === CHANGE);
const dialog = (name: string) => screen.getByRole('dialog', { name });

async function loaded() {
  render(<OpsOrderDetailPage />);
  await screen.findByRole('region', { name: '주문 요약' });
  await screen.findByText('결제 내역이 아직 없어요');
}
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
/** 다른 탭에 갔다가 5초 넘게 지난 뒤 돌아온다 (조용한 재조회) */
const returnToTab = async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6_000);
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await settle();
};

const REVIEW_TITLE = '검토를 시작할까요?';
const QUEUE_TITLE = '제작 대기로 바꿀까요?';
async function openReview() {
  await loaded();
  fireEvent.click(reviewButton()!);
  await screen.findByRole('dialog', { name: REVIEW_TITLE });
}
async function openQueue() {
  await loaded();
  fireEvent.click(queueButton()!);
  await screen.findByRole('dialog', { name: QUEUE_TITLE });
}
const confirm = (title: string, name: string) =>
  fireEvent.click(within(dialog(title)).getByRole('button', { name }));

describe('10 주문 처리 카드: 버튼', () => {
  it('접수(RECEIVED) 주문의 다음 진행 단계는 검토 시작이다', async () => {
    setup();
    await loaded();
    expect(reviewButton()).not.toBeNull();
    expect(queueButton()).toBeNull();
  });

  it('확인 중(REVIEWING)이고 결제 완료(PAID)면 제작 대기로 전환할 수 있다', async () => {
    setup({ status: 'REVIEWING', paymentStatus: 'PAID' });
    await loaded();
    expect(queueButton()).not.toBeNull();
    expect(reviewButton()).toBeNull();
  });

  it('확인 중이어도 결제 전(UNPAID)이면 제작 대기로 전환하지 못하는 이유를 안내한다', async () => {
    setup({ status: 'REVIEWING', paymentStatus: 'UNPAID' });
    await loaded();
    expect(queueButton()).toBeNull();
    expect(reviewButton()).toBeNull();
    expect(card()!.textContent).toContain(
      '결제가 확인된 주문만 제작 대기로 바꿀 수 있어요. 결제 카드에서 입금을 먼저 확인해주세요.',
    );
  });

  it.each([
    ['출고', 'SHIPPED'],
    ['취소', 'CANCELLED'],
    ['반려', 'REJECTED'],
  ] as const)('%s 주문에는 카드 자체가 없다', async (_name, status) => {
    setup({ status });
    await loaded();
    expect(card()).toBeNull();
  });

  it('주문 상세를 다시 받다 실패해 최신이 아니면 숨긴다', async () => {
    const { state } = setup();
    await loaded();
    expect(reviewButton()).not.toBeNull();

    // 다음 조회부터 주문 상세만 실패
    vi.stubGlobal('fetch', async (input: string) => {
      const { pathname } = new URL(input, 'http://localhost');
      if (pathname === PATH) return apiError(500, 'INTERNAL_ERROR');
      if (pathname.endsWith('/payments')) return pageBody([]);
      if (pathname.endsWith('/status-events')) return pageBody([]);
      return json(200, state.order);
    });
    await returnToTab();
    await screen.findByText(/최신 주문 정보를 확인하지 못했어요/);
    expect(card()).toBeNull();
  });

  it('검토 정보 카드 위에 놓인다', async () => {
    setup();
    await loaded();
    const review = screen.getByRole('region', { name: '검토 정보' });
    expect(
      card()!.compareDocumentPosition(review) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe('10 주문 처리 카드: 확인 대화상자', () => {
  it('검토 시작: 주문번호와 상태 변화를 안내하고, 취소하면 요청 없이 닫힌다', async () => {
    const { calls } = setup();
    await openReview();

    const box = dialog(REVIEW_TITLE);
    expect(box.textContent).toContain(ORDER_NO);
    expect(box.textContent).toContain(
      '접수(RECEIVED)에서 확인 중(REVIEWING)으로 바뀌어요',
    );
    fireEvent.click(within(box).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts(calls)).toHaveLength(0);
  });

  it('제작 대기: 결제가 확인된 주문이라는 점과 상태 변화를 안내한다', async () => {
    setup({ status: 'REVIEWING', paymentStatus: 'PAID' });
    await openQueue();
    const text = dialog(QUEUE_TITLE).textContent;
    expect(text).toContain('결제가 확인된 주문이에요');
    expect(text).toContain('확인 중(REVIEWING)에서 제작 대기(QUEUED)로 바뀌고');
  });
});

describe('10 운영자 주문 반려 · 취소', () => {
  const REJECT_TITLE = '주문을 반려할까요?';
  const CANCEL_TITLE = '주문을 취소할까요?';

  it.each([
    ['RECEIVED', null, false, true],
    ['REVIEWING', null, true, true],
    ['QUEUED', null, false, true],
    ['QUEUED', '2026-10-21T01:00:00Z', false, false],
    ['PRINTING', '2026-10-21T01:00:00Z', false, false],
    ['COMPLETED', '2026-10-21T01:00:00Z', false, false],
  ] as const)(
    '%s, 출력 시작 %s에서 허용된 반려 · 취소 버튼만 보인다',
    async (status, printingStartedAt, reject, cancel) => {
      setup({ status, printingStartedAt });
      await loaded();
      const actions = within(card()!);
      expect(
        Boolean(actions.queryByRole('button', { name: '주문 반려' })),
      ).toBe(reject);
      expect(
        Boolean(actions.queryByRole('button', { name: '주문 취소' })),
      ).toBe(cancel);
    },
  );

  it('빈 반려 사유를 막고, 반려 후 주문 · 결제 · 이력을 다시 받는다', async () => {
    const { calls } = setup({ status: 'REVIEWING', paymentStatus: 'PAID' });
    await loaded();
    fireEvent.click(within(card()!).getByRole('button', { name: '주문 반려' }));
    const box = within(dialog(REJECT_TITLE));
    const reason = box.getByRole('textbox', {
      name: '고객에게 보낼 반려 사유 (필수)',
      description: '반려 메일과 주문 이력에 그대로 보여요.',
    });
    const submit = box.getByRole('button', { name: '주문 반려하기' });
    expect(box.getByText(/고객에게 반려 메일이 가요/)).toBeTruthy();
    expect(box.getByText(/결제 상태가 환불 대기로 바뀌어요/)).toBeTruthy();
    expect(submit.hasAttribute('disabled')).toBe(true);
    fireEvent.change(reason, { target: { value: '   ' } });
    fireEvent.click(submit);
    expect(posts(calls)).toHaveLength(0);

    fireEvent.change(reason, {
      target: { value: '  제작 조건이 맞지 않음  ' },
    });
    fireEvent.click(submit);
    await screen.findByText('주문을 반려했어요.');
    const [post] = posts(calls);
    expect(post.body).toEqual({
      toStatus: 'REJECTED',
      reason: '제작 조건이 맞지 않음',
    });
    expect(post.headers.get('Idempotency-Key')).toBeTruthy();
    const summary = within(screen.getByRole('region', { name: '주문 요약' }));
    await summary.findByText('REJECTED');
    await summary.findByText('REFUND_REQUESTED');
    await within(
      screen.getByRole('list', { name: '주문 상태 타임라인' }),
    ).findByText('사유: 제작 조건이 맞지 않음');
    expect(countCalls(calls, `GET ${PATH}/payments`)).toBe(2);
  });

  it('확인 창에서 돌아가면 요청하지 않고, 다시 열어 확인하면 주문을 취소한다', async () => {
    const { calls } = setup({ status: 'QUEUED', paymentStatus: 'PAID' });
    await loaded();
    const button = within(card()!).getByRole('button', { name: '주문 취소' });
    fireEvent.click(button);
    expect(
      within(dialog(CANCEL_TITLE)).getByText(/고객에게 취소 메일이 가요/),
    ).toBeTruthy();
    confirm(CANCEL_TITLE, '돌아가기');
    expect(posts(calls)).toHaveLength(0);

    fireEvent.click(button);
    confirm(CANCEL_TITLE, '주문 취소하기');
    await screen.findByText('주문을 취소했어요.');
    expect(posts(calls).map((call) => call.body)).toEqual([
      { toStatus: 'CANCELLED' },
    ]);
    const summary = within(screen.getByRole('region', { name: '주문 요약' }));
    await summary.findByText('CANCELLED');
    await summary.findByText('REFUND_REQUESTED');
  });

  it('다른 운영자가 먼저 출력을 시작했으면 취소를 닫고 주문 상태를 다시 받는다', async () => {
    setup({ status: 'QUEUED', paymentStatus: 'PAID' }, (_call, state) => {
      state.order = {
        ...state.order,
        status: 'PRINTING',
        printingStartedAt: '2026-10-21T01:00:00Z',
      };
      return apiError(409, 'INVALID_STATUS_TRANSITION');
    });
    await loaded();
    fireEvent.click(within(card()!).getByRole('button', { name: '주문 취소' }));
    confirm(CANCEL_TITLE, '주문 취소하기');

    await screen.findByText(/주문 상태가 바뀌어 지금은 이 처리를 할 수 없어요/);
    expect(screen.queryByRole('dialog')).toBeNull();
    await within(screen.getByRole('region', { name: '주문 요약' })).findByText(
      'PRINTING',
    );
    expect(
      within(card()!).queryByRole('button', { name: '주문 취소' }),
    ).toBeNull();
  });

  it('권한 오류는 반려 사유를 유지하고, 응답을 못 받은 반려의 사유를 바꾸면 새 키로 보낸다', async () => {
    const { calls } = setup(
      { status: 'REVIEWING' },
      vi
        .fn(() => apiError(403, 'FORBIDDEN'))
        .mockImplementationOnce(() => apiError(500, 'INTERNAL_ERROR')),
    );
    await loaded();
    fireEvent.click(within(card()!).getByRole('button', { name: '주문 반려' }));
    const box = within(dialog(REJECT_TITLE));
    const reason = box.getByRole<HTMLTextAreaElement>('textbox', {
      name: '고객에게 보낼 반려 사유 (필수)',
    });
    fireEvent.change(reason, { target: { value: '첫 사유' } });
    confirm(REJECT_TITLE, '주문 반려하기');
    await box.findByText(/상태를 바꾸지 못했어요/);

    fireEvent.change(reason, { target: { value: '바꾼 사유' } });
    confirm(REJECT_TITLE, '주문 반려하기');
    await box.findByText(/상태를 바꿀 권한이 없어요/);
    expect(reason.value).toBe('바꾼 사유');
    const [first, second] = posts(calls);
    expect(second.body).toEqual({ toStatus: 'REJECTED', reason: '바꾼 사유' });
    expect(second.headers.get('Idempotency-Key')).not.toBe(
      first.headers.get('Idempotency-Key'),
    );
  });
});

describe('10 주문 처리: 성공', () => {
  it('검토 시작: toStatus REVIEWING과 Idempotency-Key로 보내고, 닫은 뒤 주문 · 결제 · 이력을 다시 받는다', async () => {
    const { calls } = setup();
    await openReview();
    confirm(REVIEW_TITLE, '검토 시작하기');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const post = posts(calls)[0];
    expect(post?.body).toEqual({ toStatus: 'REVIEWING' });
    expect(post?.headers.get('Idempotency-Key')).toBeTruthy();
    expect(posts(calls)).toHaveLength(1);

    expect(screen.getByText('검토를 시작했어요.')).toBeTruthy();
    await waitFor(() => {
      expect(countCalls(calls, `GET ${PATH}`)).toBe(2);
      expect(countCalls(calls, `GET ${PATH}/payments`)).toBe(2);
      expect(countCalls(calls, `GET ${PATH}/status-events`)).toBe(2);
    });
    // 새 상태(확인 중, 결제 전)에 맞춰 검토 시작은 사라지고 제작 대기 안내가 나온다
    await waitFor(() => expect(reviewButton()).toBeNull());
    expect(card()!.textContent).toContain('결제가 확인된 주문만');
  });

  it('결제 완료 주문의 검토 시작 뒤에는 제작 대기로 전환 버튼이 이어서 나온다', async () => {
    setup({ paymentStatus: 'PAID' });
    await openReview();
    confirm(REVIEW_TITLE, '검토 시작하기');

    await waitFor(() => expect(queueButton()).not.toBeNull());
    expect(reviewButton()).toBeNull();
  });

  it('제작 대기로 전환: toStatus QUEUED로 보내고 성공 알림 뒤 버튼이 사라진다', async () => {
    const { calls } = setup({ status: 'REVIEWING', paymentStatus: 'PAID' });
    await openQueue();
    confirm(QUEUE_TITLE, '제작 대기로 바꾸기');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts(calls)[0]?.body).toEqual({ toStatus: 'QUEUED' });
    expect(screen.getByText('제작 대기로 바꿨어요.')).toBeTruthy();
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));
    await waitFor(() => expect(queueButton()).toBeNull());
    // 주문 요약 배지도 서버의 새 상태
    await waitFor(() =>
      expect(
        within(screen.getByRole('region', { name: '주문 요약' })).getByText(
          'QUEUED',
        ),
      ).toBeTruthy(),
    );
  });

  it('성공한 직후에는 새 상세가 오기 전에 같은 상태에서 다시 누를 수 없다', async () => {
    // 재조회가 오래 걸리는 상황: 두 번째 상세 조회를 붙잡아 둔다
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const state: State = {
      order: order({ status: 'RECEIVED', paymentStatus: 'UNPAID' }),
      payments: [],
    };
    let detailCalls = 0;
    const calls = fakeBackend({
      [`GET ${PATH}`]: async () => {
        detailCalls += 1;
        if (detailCalls > 1) await gate;
        return json(200, state.order);
      },
      [`GET ${PATH}/status-events`]: () => pageBody([statusEvent(1)]),
      [`GET ${PATH}/payments`]: () => pageBody([]),
      'GET /api/v1/materials': () => json(200, CATALOG.materials),
      'GET /api/v1/finishes': () => json(200, CATALOG.finishes),
      [CHANGE]: (call) => apply(call, state),
    });
    await openReview();
    confirm(REVIEW_TITLE, '검토 시작하기');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(detailCalls).toBe(2));
    expect(reviewButton()).toBeNull();
    expect(posts(calls)).toHaveLength(1);
    release();
    await settle();
  });

  it('다른 운영자가 먼저 처리했으면(200 DUPLICATE) 이미 그 상태라고 알리고 최신 내용을 받는다', async () => {
    const { calls } = setup({}, (_call, state) => {
      state.order = { ...state.order, status: 'REVIEWING' };
      return json(200, {
        seq: 3,
        fromStatus: 'REVIEWING',
        toStatus: 'REVIEWING',
        applied: false,
        notAppliedReason: 'DUPLICATE',
        recordedAt: '2026-11-06T05:00:00Z',
      });
    });
    await openReview();
    confirm(REVIEW_TITLE, '검토 시작하기');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      screen.getByText(
        '이미 확인 중(REVIEWING) 상태예요. 최신 내용을 불러왔어요.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText('검토를 시작했어요.')).toBeNull();
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));
  });

  it('서버는 처리했는데 응답을 못 받아 화면이 먼저 REVIEWING이 된 뒤 같은 키로 재생된 성공을 받아도 제작 대기 버튼이 나온다', async () => {
    let connected = false;
    const { calls } = setup({ paymentStatus: 'PAID' }, (call, state) => {
      if (!connected) {
        apply(call, state); // 서버는 처리했다
        throw new TypeError('Failed to fetch'); // 응답은 못 받았다
      }
      return json(201, {
        seq: 2,
        fromStatus: 'RECEIVED',
        toStatus: 'REVIEWING',
        applied: true,
        recordedAt: '2026-11-06T05:00:00Z',
      }); // 같은 키 재생: 처음 응답 그대로
    });
    await openReview();
    confirm(REVIEW_TITLE, '검토 시작하기');
    await within(dialog(REVIEW_TITLE)).findByRole('alert');
    // 재조회로 화면은 이미 REVIEWING이다
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));

    connected = true;
    confirm(REVIEW_TITLE, '검토 시작하기');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(queueButton()).not.toBeNull());
    expect(reviewButton()).toBeNull();
    const keys = posts(calls).map((call) =>
      call.headers.get('Idempotency-Key'),
    );
    expect(keys[1]).toBe(keys[0]);
  });

  it('대화상자를 열어 둔 사이 다른 운영자가 검토를 시작해 화면이 REVIEWING이 된 뒤 DUPLICATE를 받아도 제작 대기 버튼이 나온다', async () => {
    const { calls, state } = setup({ paymentStatus: 'PAID' }, () =>
      json(200, {
        seq: 3,
        fromStatus: 'REVIEWING',
        toStatus: 'REVIEWING',
        applied: false,
        notAppliedReason: 'DUPLICATE',
        recordedAt: '2026-11-06T05:00:00Z',
      }),
    );
    await openReview();
    // 다른 운영자가 먼저 검토를 시작했고, 이 탭은 재방문 재조회로 REVIEWING을 받았다
    state.order = { ...state.order, status: 'REVIEWING' };
    await returnToTab();
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));

    confirm(REVIEW_TITLE, '검토 시작하기');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      screen.getByText(
        '이미 확인 중(REVIEWING) 상태예요. 최신 내용을 불러왔어요.',
      ),
    ).toBeTruthy();
    await waitFor(() => expect(queueButton()).not.toBeNull());
  });

  it('요청 중에는 버튼이 잠기고 중복 요청 · 닫기가 막힌다', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { calls } = setup({}, async (call, state) => {
      await gate;
      return apply(call, state);
    });
    await openReview();
    confirm(REVIEW_TITLE, '검토 시작하기');

    const box = dialog(REVIEW_TITLE);
    const busy = await within(box).findByRole('button', {
      name: '시작하는 중',
    });
    expect(busy.hasAttribute('disabled')).toBe(true);
    expect(
      within(box)
        .getByRole('button', { name: '취소' })
        .hasAttribute('disabled'),
    ).toBe(true);
    // 다시 누르거나 Esc로 닫으려 해도 요청은 하나이고 대화상자는 남는다
    fireEvent.click(busy);
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeNull();
    expect(posts(calls)).toHaveLength(1);

    release();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts(calls)).toHaveLength(1);
  });
});

describe('10 주문 처리: 실패', () => {
  it('결제 전인데 제작 대기를 요청해 거절되면(409 PAYMENT_REQUIRED) 닫고 안내하며 최신 내용을 받는다', async () => {
    // 화면은 PAID였지만 서버는 아직 결제를 확인하지 않았다(또는 환불로 바뀜)
    const { calls } = setup(
      { status: 'REVIEWING', paymentStatus: 'PAID' },
      (_call, state) => {
        state.order = { ...state.order, paymentStatus: 'UNPAID' };
        return apiError(409, 'PAYMENT_REQUIRED');
      },
    );
    await openQueue();
    confirm(QUEUE_TITLE, '제작 대기로 바꾸기');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      screen.getByText(
        '결제가 확인되지 않은 주문이라 제작 대기로 바꿀 수 없어요. 입금을 확인한 뒤 다시 해주세요. 최신 내용을 불러왔어요.',
      ),
    ).toBeTruthy();
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));
    // 새 상세(UNPAID)에 맞춰 버튼 대신 안내
    await waitFor(() => expect(queueButton()).toBeNull());
    expect(card()!.textContent).toContain('결제가 확인된 주문만');
  });

  it('허용되지 않는 전이(409 INVALID_STATUS_TRANSITION)면 닫고 안내하며 최신 내용을 받는다', async () => {
    const { calls } = setup({}, (_call, state) => {
      // 다른 운영자가 반려했다
      state.order = { ...state.order, status: 'REJECTED' };
      return apiError(409, 'INVALID_STATUS_TRANSITION');
    });
    await openReview();
    confirm(REVIEW_TITLE, '검토 시작하기');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      screen.getByText(
        '주문 상태가 바뀌어 지금은 이 처리를 할 수 없어요. 최신 내용을 불러왔어요.',
      ),
    ).toBeTruthy();
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));
    await waitFor(() => expect(reviewButton()).toBeNull());
  });

  it('오래된 화면에서 보낸 제작 대기 요청이 400 VALIDATION_FAILED로 거절돼도(서버는 이미 제작 중이면 재제작 되돌림으로 봄) 상태가 바뀐 것으로 닫고 안내하며 최신 내용을 받는다', async () => {
    const { calls } = setup(
      { status: 'REVIEWING', paymentStatus: 'PAID' },
      (_call, state) => {
        // 화면은 REVIEWING이지만 실제 주문은 이미 출력 중이다
        state.order = { ...state.order, status: 'PRINTING' };
        return apiError(400, 'VALIDATION_FAILED');
      },
    );
    await openQueue();
    confirm(QUEUE_TITLE, '제작 대기로 바꾸기');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      screen.getByText(
        '주문 상태가 바뀌어 지금은 이 처리를 할 수 없어요. 최신 내용을 불러왔어요.',
      ),
    ).toBeTruthy();
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));
    await waitFor(() => expect(queueButton()).toBeNull());
  });

  it('주문이 없으면(404) 닫고 안내한다', async () => {
    setup({}, () => apiError(404, 'NOT_FOUND'));
    await openReview();
    confirm(REVIEW_TITLE, '검토 시작하기');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      screen.getByText('주문을 찾을 수 없어요. 목록에서 다시 확인해주세요.'),
    ).toBeTruthy();
  });

  it('권한이 없으면(403) 대화상자 안에 알리고 주문은 다시 받지 않는다', async () => {
    const { calls } = setup({}, () => apiError(403, 'FORBIDDEN'));
    await openReview();
    confirm(REVIEW_TITLE, '검토 시작하기');

    const alert = await within(dialog(REVIEW_TITLE)).findByRole('alert');
    expect(alert.textContent).toBe(
      '상태를 바꿀 권한이 없어요. 운영자 또는 관리자 계정이 필요해요.',
    );
    expect(countCalls(calls, `GET ${PATH}`)).toBe(1);
    // 서버가 거절했으니 다음 시도는 새 키
    confirm(REVIEW_TITLE, '검토 시작하기');
    await waitFor(() => expect(posts(calls)).toHaveLength(2));
    const keys = posts(calls).map((call) =>
      call.headers.get('Idempotency-Key'),
    );
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('연결이 끊기면 열어 둔 채 알리고 처리 여부를 보려고 다시 받는다. 다시 누르면 같은 키로 보낸다', async () => {
    let connected = false;
    const { calls } = setup({}, (call, state) => {
      if (!connected) throw new TypeError('Failed to fetch');
      return apply(call, state);
    });
    await openReview();
    confirm(REVIEW_TITLE, '검토 시작하기');

    const alert = await within(dialog(REVIEW_TITLE)).findByRole('alert');
    expect(alert.textContent).toContain('서버에 연결할 수 없어요.');
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));

    connected = true;
    confirm(REVIEW_TITLE, '검토 시작하기');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const keys = posts(calls).map((call) =>
      call.headers.get('Idempotency-Key'),
    );
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it('서버 오류(5xx)는 같은 키로 다시 보낸다', async () => {
    let failing = true;
    const { calls } = setup({}, (call, state) =>
      failing ? apiError(500, 'INTERNAL_ERROR') : apply(call, state),
    );
    await openReview();
    confirm(REVIEW_TITLE, '검토 시작하기');

    const alert = await within(dialog(REVIEW_TITLE)).findByRole('alert');
    expect(alert.textContent).toBe(
      '상태를 바꾸지 못했어요. 잠시 후 다시 시도해주세요.',
    );
    failing = false;
    confirm(REVIEW_TITLE, '검토 시작하기');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const keys = posts(calls).map((call) =>
      call.headers.get('Idempotency-Key'),
    );
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it('실패 뒤 다시 열면 이전 오류는 지워진다', async () => {
    setup({}, () => apiError(403, 'FORBIDDEN'));
    await openReview();
    confirm(REVIEW_TITLE, '검토 시작하기');
    await within(dialog(REVIEW_TITLE)).findByRole('alert');

    fireEvent.click(
      within(dialog(REVIEW_TITLE)).getByRole('button', { name: '취소' }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(reviewButton()!);
    await screen.findByRole('dialog', { name: REVIEW_TITLE });
    expect(within(dialog(REVIEW_TITLE)).queryByRole('alert')).toBeNull();
  });
});
