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
import {
  CATALOG,
  orderDetail,
  orderPayment,
} from '@/features/orders/utils/test-order';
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
const CONFIRM = `POST ${PATH}/payments/confirm`;
/** 공급가 30,000 + 부가세 3,000 */
const UNPAID = 33_000;
const customer = {
  publicId: 'c0ffee00-0000-4000-8000-000000000001',
  name: '김고객',
  email: 'kim@example.com',
  phone: '010-1234-5678',
};
const charged = (patch: Partial<OrderDetail['remakeCharge']> = {}) => ({
  totalKrw: 30_000,
  vatKrw: 3_000,
  paidKrw: 0,
  pending: true,
  dueDate: '2026-11-20',
  ...patch,
});
/** 고객 귀책 재제작으로 제작 대기에 돌아왔고 추가 청구가 미납인 주문 */
const awaiting = (patch: Partial<OrderDetail> = {}) =>
  orderDetail({
    customer,
    status: 'QUEUED',
    paymentStatus: 'PAID',
    remakeCount: 1,
    remakeCharge: charged(),
    ...patch,
  });
const confirmed = {
  orderNo: ORDER_NO,
  status: 'QUEUED',
  paymentStatus: 'PAID',
  currency: 'KRW',
  amountKrw: UNPAID,
  method: '계좌이체',
  paidAt: '2026-10-21T02:10:00.000Z',
  confirmedAt: '2026-10-21T02:12:30.000Z',
};
const pageBody = <T,>(items: T[]) =>
  json(200, { items, page: 1, size: 100, total: items.length });

type State = { order: OrderDetail; payments: OrderPayment[] };
type Confirm = (
  call: BackendCall,
  state: State,
) => Response | Promise<Response>;

/** 추가 청구 입금 확인이 성공하면 미납이 풀리고 재제작 결제 내역이 생기는 가짜 백엔드 */
const succeed: Confirm = (_call, state) => {
  const { totalKrw, vatKrw } = state.order.remakeCharge;
  state.order = {
    ...state.order,
    remakeCharge: charged({
      totalKrw,
      vatKrw,
      paidKrw: totalKrw + vatKrw,
      pending: false,
    }),
  };
  state.payments = [
    ...state.payments,
    orderPayment({ purpose: 'REMAKE', amountKrw: totalKrw + vatKrw }),
  ];
  return json(201, confirmed);
};

function setup(
  initial: Partial<OrderDetail> = {},
  confirm: Confirm = succeed,
  payments: OrderPayment[] = [orderPayment()],
) {
  const state: State = { order: awaiting(initial), payments };
  const calls = fakeBackend({
    [`GET ${PATH}`]: () => json(200, state.order),
    [`GET ${PATH}/status-events`]: () => pageBody([statusEvent(1)]),
    [`GET ${PATH}/payments`]: () => pageBody(state.payments),
    'GET /api/v1/materials': () => json(200, CATALOG.materials),
    'GET /api/v1/finishes': () => json(200, CATALOG.finishes),
    [CONFIRM]: (call) => confirm(call, state),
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

const TRIGGER = '추가 청구 입금 확인';
const DIALOG = '추가 청구 입금을 확인할까요?';
const paymentCard = () => screen.getByRole('region', { name: '결제' });
const triggerIn = () =>
  within(paymentCard()).queryByRole('button', { name: TRIGGER });
const orderTrigger = () =>
  within(paymentCard()).queryByRole('button', { name: '입금 확인' });
const printButton = () => screen.queryByRole('button', { name: '출력 시작' });
const dialog = () => screen.getByRole('dialog', { name: DIALOG });
const field = (label: string) => within(dialog()).getByLabelText(label);
const posts = (calls: BackendCall[]) =>
  calls.filter((call) => `${call.method} ${call.path}` === CONFIRM);
const BLOCKED = '재제작 추가 청구의 입금이 확인된 뒤 출력할 수 있어요.';

async function loaded() {
  render(<OpsOrderDetailPage />);
  await screen.findByRole('region', { name: '주문 요약' });
  await screen.findByText('주문 대금 결제');
}
async function openDialog() {
  await loaded();
  fireEvent.click(triggerIn()!);
  await screen.findByRole('dialog', { name: DIALOG });
}
const fill = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });
const submit = () =>
  fireEvent.click(
    within(dialog()).getByRole('button', { name: '입금 확인하기' }),
  );
/** 올바른 입력을 채운다 (입금 시각은 고정) */
function fillValid(patch: { amount?: string; method?: string } = {}) {
  fill('입금액 (원)', patch.amount ?? String(UNPAID));
  fill('결제 수단', patch.method ?? '계좌이체');
  fill('입금 시각', '2026-10-21T11:10');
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

describe('72 추가 청구 입금 확인 버튼', () => {
  it('미납 재제작 추가 청구가 있으면 결제 카드에 보이고, 주문 대금 입금 확인은 없다', async () => {
    setup();
    await loaded();
    expect(triggerIn()).not.toBeNull();
    expect(orderTrigger()).toBeNull();
  });

  it.each([
    ['제작 대기', {}],
    ['제작 중', { status: 'PRINTING' as const }],
    ['제작 완료', { status: 'COMPLETED' as const }],
  ])('%s 주문에도 보인다', async (_name, patch) => {
    setup(patch);
    await loaded();
    expect(triggerIn()).not.toBeNull();
  });

  it.each([
    [
      '미납 청구가 없는(회사 귀책) 주문',
      { remakeCharge: charged({ totalKrw: 0, vatKrw: 0, pending: false }) },
    ],
    [
      '이미 다 받은 주문',
      { remakeCharge: charged({ paidKrw: UNPAID, pending: false }) },
    ],
    ['취소된 주문', { status: 'CANCELLED' as const }],
    ['반려된 주문', { status: 'REJECTED' as const }],
  ])('%s에는 버튼이 없다', async (_name, patch) => {
    setup(patch);
    await loaded();
    expect(triggerIn()).toBeNull();
  });

  it('주문 상세를 다시 받다 실패해 최신이 아니면 숨긴다', async () => {
    const { state } = setup();
    await loaded();
    expect(triggerIn()).not.toBeNull();

    // 다음 조회부터 주문 상세만 실패
    vi.stubGlobal('fetch', async (input: string) => {
      const { pathname } = new URL(input, 'http://localhost');
      if (pathname === PATH) return apiError(500, 'INTERNAL_ERROR');
      if (pathname.endsWith('/payments')) return pageBody(state.payments);
      if (pathname.endsWith('/status-events')) return pageBody([]);
      return json(200, state.order);
    });
    await returnToTab();
    await screen.findByText(/최신 주문 정보를 확인하지 못했어요/);
    expect(triggerIn()).toBeNull();
  });

  it('미납이어도 출력 시작은 막혀 있다(입금을 확인할 때까지)', async () => {
    setup();
    await loaded();
    expect(screen.getByText(BLOCKED)).toBeTruthy();
    expect(printButton()).toBeNull();
  });
});

describe('72 추가 청구 입금 확인 대화상자', () => {
  it('주문번호 · 미납 추가 청구 안내를 보이고 입금액은 비워 둔다', async () => {
    setup();
    await openDialog();

    const box = dialog();
    expect(box.textContent).toContain(ORDER_NO);
    expect(box.textContent).toContain('재제작 추가 청구가 결제된 것으로 기록');
    expect(box.textContent).toContain(
      '미납 추가 청구(부가세 포함) 33,000원과 같아야 해요.',
    );
    expect((field('입금액 (원)') as HTMLInputElement).value).toBe('');
    expect((field('결제 수단') as HTMLInputElement).value).toBe('계좌이체');
    expect(document.activeElement).toBe(field('입금액 (원)'));
  });

  it('앞선 추가 청구를 이미 받았다면 총 청구액이 아니라 남은 금액을 안내한다', async () => {
    setup({
      remakeCharge: charged({
        totalKrw: 70_000,
        vatKrw: 7_000,
        paidKrw: UNPAID,
      }),
    });
    await openDialog();
    expect(dialog().textContent).toContain(
      '미납 추가 청구(부가세 포함) 44,000원과 같아야 해요.',
    );
  });

  it('입력이 틀리면 요청 없이 알려 주고 첫 오류 칸으로 포커스를 옮긴다', async () => {
    const { calls } = setup();
    await openDialog();

    fill('입금액 (원)', '삼만원');
    fill('결제 수단', '   ');
    submit();

    const box = dialog();
    expect(box.textContent).toContain('입금액은 숫자만 입력해주세요.');
    expect(box.textContent).toContain('결제 수단을 입력해주세요.');
    expect(document.activeElement).toBe(field('입금액 (원)'));
    expect(posts(calls)).toHaveLength(0);
  });

  it('취소하면 닫히고, 다시 열면 입력이 비워진다', async () => {
    setup();
    await openDialog();
    fill('입금액 (원)', '123');
    fireEvent.click(within(dialog()).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(triggerIn()!);
    await screen.findByRole('dialog');
    expect((field('입금액 (원)') as HTMLInputElement).value).toBe('');
  });
});

describe('72 추가 청구 입금 확인 성공', () => {
  it('REMAKE 목적 본문과 Idempotency-Key로 보내고, 닫은 뒤 주문 · 결제 · 이력을 다시 받는다', async () => {
    const { calls } = setup();
    await openDialog();

    fillValid({ amount: '33,000' });
    fill('메모 (선택)', '  입금자명 확인  ');
    submit();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [post] = posts(calls);
    expect(post?.body).toEqual({
      amountKrw: UNPAID,
      method: '계좌이체',
      paidAt: '2026-10-21T02:10:00.000Z',
      purpose: 'REMAKE',
      memo: '입금자명 확인',
    });
    expect(post?.headers.get('Idempotency-Key')).toBeTruthy();
    expect(posts(calls)).toHaveLength(1);

    expect(
      screen.getByText('33,000원 추가 청구 입금을 확인했어요.'),
    ).toBeTruthy();
    await waitFor(() => {
      expect(countCalls(calls, `GET ${PATH}`)).toBe(2);
      expect(countCalls(calls, `GET ${PATH}/payments`)).toBe(2);
      expect(countCalls(calls, `GET ${PATH}/status-events`)).toBe(2);
    });
    // 새 결제 내역이 보이고 버튼은 없다
    await screen.findByText('재제작 추가 결제');
    expect(triggerIn()).toBeNull();
  });

  it('입금이 확인되면 출력 시작 안내가 풀려 출력 시작 버튼이 나온다', async () => {
    setup();
    await openDialog();
    fillValid();
    submit();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(printButton()).not.toBeNull());
    expect(screen.queryByText(BLOCKED)).toBeNull();
  });

  it('요청 중에는 버튼이 잠기고 중복 요청 · 닫기가 막힌다', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { calls } = setup({}, async (call, state) => {
      await gate;
      return succeed(call, state);
    });
    await openDialog();
    fillValid();
    submit();

    const button = await within(dialog()).findByRole('button', {
      name: '확인하는 중',
    });
    expect(button.hasAttribute('disabled')).toBe(true);
    fireEvent.submit(dialog().querySelector('form')!);
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeNull();
    expect(posts(calls)).toHaveLength(1);

    release();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts(calls)).toHaveLength(1);
  });
});

describe('72 추가 청구 입금 확인 실패', () => {
  it('미납액과 다른 입금액도 그대로 보내고, 서버가 다르다고 하면(400) 입금액 칸에 알린 뒤 열어 둔다. 다음 시도는 새 키로 보낸다', async () => {
    const { calls } = setup({}, (call, state) =>
      (call.body as { amountKrw: number }).amountKrw === UNPAID
        ? succeed(call, state)
        : apiError(400, 'PAYMENT_AMOUNT_MISMATCH'),
    );
    await openDialog();
    fillValid({ amount: '30000' });
    submit();

    await within(dialog()).findByText(
      '입금액이 미납 추가 청구(부가세 포함)와 달라요. 입금 내역을 다시 확인해주세요.',
    );
    expect(posts(calls)[0]?.body).toMatchObject({
      amountKrw: 30_000,
      purpose: 'REMAKE',
    });
    expect((field('입금액 (원)') as HTMLInputElement).value).toBe('30000');
    expect(countCalls(calls, `GET ${PATH}`)).toBe(1);

    fill('입금액 (원)', String(UNPAID));
    submit();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const keys = posts(calls).map((call) =>
      call.headers.get('Idempotency-Key'),
    );
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('다른 운영자가 먼저 확인했으면(409) 닫고 안내하며 최신 내용을 받는다', async () => {
    const { calls } = setup({}, (_call, state) => {
      state.order = {
        ...state.order,
        remakeCharge: charged({ paidKrw: UNPAID, pending: false }),
      };
      state.payments = [
        ...state.payments,
        orderPayment({ purpose: 'REMAKE', amountKrw: UNPAID }),
      ];
      return apiError(409, 'PAYMENT_ALREADY_CONFIRMED');
    });
    await openDialog();
    fillValid();
    submit();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      screen.getByText(
        '미납 추가 청구가 없어요. 이미 입금이 확인됐을 수 있어요. 최신 내용을 불러왔어요.',
      ),
    ).toBeTruthy();
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));
    await screen.findByText('재제작 추가 결제');
    expect(triggerIn()).toBeNull();
  });

  it('취소 · 반려된 주문(409)이면 닫고 안내하며 최신 내용을 받는다', async () => {
    const { calls } = setup({}, (_call, state) => {
      state.order = { ...state.order, status: 'CANCELLED' };
      return apiError(409, 'INVALID_STATUS_TRANSITION');
    });
    await openDialog();
    fillValid();
    submit();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      screen.getByText(
        '취소되거나 반려된 주문이라 입금을 확인할 수 없어요. 최신 내용을 불러왔어요.',
      ),
    ).toBeTruthy();
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));
    await waitFor(() => expect(triggerIn()).toBeNull());
  });

  it('권한이 없으면(403) 대화상자 안에 알리고 주문은 다시 받지 않는다', async () => {
    const { calls } = setup({}, () => apiError(403, 'FORBIDDEN'));
    await openDialog();
    fillValid();
    submit();

    const alert = await within(dialog()).findByRole('alert');
    expect(alert.textContent).toBe(
      '입금을 확인할 권한이 없어요. 운영자 또는 관리자 계정이 필요해요.',
    );
    expect(countCalls(calls, `GET ${PATH}`)).toBe(1);
  });

  it('연결이 끊기면 열어 둔 채 알리고 다시 받는다. 같은 입력은 같은 키로, 고친 입력은 새 키로 보낸다', async () => {
    let connected = false;
    const { calls } = setup({}, (call, state) => {
      if (!connected) throw new TypeError('Failed to fetch');
      return succeed(call, state);
    });
    await openDialog();
    fillValid();
    submit();

    const alert = await within(dialog()).findByRole('alert');
    expect(alert.textContent).toContain('서버에 연결할 수 없어요.');
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));

    submit();
    await within(dialog()).findByRole('alert');
    await waitFor(() => expect(posts(calls)).toHaveLength(2));
    fill('결제 수단', '무통장입금');
    connected = true;
    submit();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const keys = posts(calls).map((call) =>
      call.headers.get('Idempotency-Key'),
    );
    expect(keys).toHaveLength(3);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('서버 오류(5xx)는 같은 키로 다시 보낸다', async () => {
    let failing = true;
    const { calls } = setup({}, (call, state) =>
      failing ? apiError(500, 'INTERNAL_ERROR') : succeed(call, state),
    );
    await openDialog();
    fillValid();
    submit();

    await within(dialog()).findByRole('alert');
    failing = false;
    submit();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const keys = posts(calls).map((call) =>
      call.headers.get('Idempotency-Key'),
    );
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });
});

describe('72 주문 대금 입금 확인과 섞이지 않는다', () => {
  it('결제 전 주문의 입금 확인은 여전히 ORDER 목적이다', async () => {
    const { calls } = setup(
      {
        status: 'RECEIVED',
        paymentStatus: 'UNPAID',
        remakeCount: 0,
        remakeCharge: charged({ totalKrw: 0, vatKrw: 0, pending: false }),
      },
      (_call, state) => {
        state.order = { ...state.order, paymentStatus: 'PAID' };
        state.payments = [orderPayment()];
        return json(201, { ...confirmed, status: 'RECEIVED' });
      },
      [],
    );
    render(<OpsOrderDetailPage />);
    await screen.findByText('결제 내역이 아직 없어요');
    expect(triggerIn()).toBeNull();

    fireEvent.click(orderTrigger()!);
    const box = await screen.findByRole('dialog', {
      name: '입금을 확인할까요?',
    });
    fireEvent.change(within(box).getByLabelText('입금액 (원)'), {
      target: { value: '1821160' },
    });
    fireEvent.click(within(box).getByRole('button', { name: '입금 확인하기' }));

    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect(posts(calls)[0]?.body).toMatchObject({ purpose: 'ORDER' });
  });
});

describe('72 연속 재제작', () => {
  it('입금을 확인한 뒤 같은 주문에 새 재제작 청구가 생겨 다시 받으면 버튼이 다시 나오고, 남은 금액을 새 키로 확인한다', async () => {
    const { calls, state } = setup();
    await openDialog();
    fillValid();
    submit();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await screen.findByText('재제작 추가 결제');
    expect(triggerIn()).toBeNull();

    // 다시 출력한 주문을 한 번 더 고객 귀책으로 되돌려 청구가 70,000 + 7,000으로 늘었다 (앞선 33,000은 받은 상태)
    state.order = {
      ...state.order,
      remakeCount: 2,
      remakeCharge: charged({
        totalKrw: 70_000,
        vatKrw: 7_000,
        paidKrw: UNPAID,
      }),
    };
    await returnToTab();
    await waitFor(() => expect(triggerIn()).not.toBeNull());

    fireEvent.click(triggerIn()!);
    await screen.findByRole('dialog', { name: DIALOG });
    expect(dialog().textContent).toContain(
      '미납 추가 청구(부가세 포함) 44,000원과 같아야 해요.',
    );
    fillValid({ amount: '44000' });
    submit();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const sent = posts(calls);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.body).toMatchObject({
      amountKrw: 44_000,
      purpose: 'REMAKE',
    });
    expect(sent[1]?.headers.get('Idempotency-Key')).not.toBe(
      sent[0]?.headers.get('Idempotency-Key'),
    );
    await waitFor(() => expect(triggerIn()).toBeNull());
  });

  it('성공했어도 다시 받은 상세가 아직 이전 상태이면 버튼은 숨겨 둔다(중복 확인 방지)', async () => {
    // 응답은 성공이지만 조회에는 아직 반영되지 않은 상태
    const { calls } = setup({}, () => json(201, confirmed));
    await openDialog();
    fillValid();
    submit();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));
    await settle();
    expect(
      screen.getByText('33,000원 추가 청구 입금을 확인했어요.'),
    ).toBeTruthy();
    expect(triggerIn()).toBeNull();
  });
});
