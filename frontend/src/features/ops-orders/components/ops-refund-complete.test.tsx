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
const REFUND = `POST ${PATH}/payments/refund-complete`;
const PAID = 1_821_160;
const customer = {
  publicId: 'c0ffee00-0000-4000-8000-000000000001',
  name: '김고객',
  email: 'kim@example.com',
  phone: '010-1234-5678',
};
const refunded = {
  orderNo: ORDER_NO,
  status: 'CANCELLED',
  paymentStatus: 'REFUNDED',
  currency: 'KRW',
  amountKrw: PAID,
  method: '계좌이체',
  refundedAt: '2026-10-23T02:30:00.000Z',
  confirmedAt: '2026-10-23T02:31:10.000Z',
};
/** 결제된 뒤 취소돼 환불 대기가 된 주문 */
const pendingRefund = (patch: Partial<OrderDetail> = {}) =>
  orderDetail({
    customer,
    status: 'CANCELLED',
    paymentStatus: 'REFUND_REQUESTED',
    ...patch,
  });
const refundRow = () =>
  orderPayment({
    kind: 'REFUND',
    occurredAt: '2026-10-23T02:30:00Z',
    createdAt: '2026-10-23T02:31:10Z',
  });
const pageBody = <T,>(items: T[]) =>
  json(200, { items, page: 1, size: 100, total: items.length });

type State = { order: OrderDetail; payments: OrderPayment[] };
type Complete = (
  call: BackendCall,
  state: State,
) => Response | Promise<Response>;

/** 환불 완료 기록이 성공하면 주문이 REFUNDED가 되고 환불 내역이 생기는 가짜 백엔드 */
const succeed: Complete = (_call, state) => {
  state.order = { ...state.order, paymentStatus: 'REFUNDED' };
  state.payments = [refundRow(), ...state.payments];
  return json(201, refunded);
};

function setup(
  initial: Partial<OrderDetail> = {},
  complete: Complete = succeed,
  payments: OrderPayment[] = [orderPayment()],
) {
  const state: State = { order: pendingRefund(initial), payments };
  const calls = fakeBackend({
    [`GET ${PATH}`]: () => json(200, state.order),
    [`GET ${PATH}/status-events`]: () => pageBody([statusEvent(1)]),
    [`GET ${PATH}/payments`]: () => pageBody(state.payments),
    'GET /api/v1/materials': () => json(200, CATALOG.materials),
    'GET /api/v1/finishes': () => json(200, CATALOG.finishes),
    [REFUND]: (call) => complete(call, state),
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

const paymentCard = () => screen.getByRole('region', { name: '결제' });
const triggerIn = () =>
  within(paymentCard()).queryByRole('button', { name: '환불 완료 기록' });
const dialog = () =>
  screen.getByRole('dialog', { name: '환불 완료를 기록할까요?' });
const field = (label: string) => within(dialog()).getByLabelText(label);
const posts = (calls: BackendCall[]) =>
  calls.filter((call) => `${call.method} ${call.path}` === REFUND);

async function loaded() {
  render(<OpsOrderDetailPage />);
  await screen.findByRole('region', { name: '주문 요약' });
  await screen.findByText('주문 대금 결제');
}
async function openDialog() {
  await loaded();
  fireEvent.click(triggerIn()!);
  await screen.findByRole('dialog', { name: '환불 완료를 기록할까요?' });
}
const fill = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });
const submit = () =>
  fireEvent.click(
    within(dialog()).getByRole('button', { name: '환불 완료 기록하기' }),
  );
/** 올바른 입력을 채운다 (환불 시각은 고정) */
function fillValid(patch: { amount?: string; method?: string } = {}) {
  fill('환불액 (원)', patch.amount ?? String(PAID));
  fill('환불 수단', patch.method ?? '계좌이체');
  fill('환불 시각', '2026-10-23T11:30');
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

describe('10 환불 완료 기록 버튼', () => {
  it('환불 대기 주문의 결제 카드에 안내와 함께 보인다', async () => {
    setup();
    await loaded();
    expect(triggerIn()).not.toBeNull();
    expect(paymentCard().textContent).toContain('환불 대기 중이에요.');
  });

  it('반려돼 환불 대기가 된 주문에도 보인다', async () => {
    setup({ status: 'REJECTED' });
    await loaded();
    expect(triggerIn()).not.toBeNull();
  });

  it.each([
    ['결제 전', { paymentStatus: 'UNPAID' as const }],
    [
      '결제 완료(PAID)',
      { paymentStatus: 'PAID' as const, status: 'QUEUED' as const },
    ],
    ['환불 완료', { paymentStatus: 'REFUNDED' as const }],
  ])('%s 주문에는 버튼이 없다', async (_name, patch) => {
    setup(patch);
    await loaded();
    expect(triggerIn()).toBeNull();
  });

  it('주문 상세가 환불 대기여도 결제 내역에 성공한 환불 기록이 있으면 없다', async () => {
    setup({}, succeed, [refundRow(), orderPayment()]);
    render(<OpsOrderDetailPage />);
    await screen.findByText('주문 대금 환불');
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

  it('환불 대기 주문에는 입금 확인 버튼이 없다', async () => {
    setup();
    await loaded();
    expect(
      within(paymentCard()).queryByRole('button', { name: '입금 확인' }),
    ).toBeNull();
  });
});

describe('10 환불 완료 기록 대화상자', () => {
  it('주문번호 · 결제 금액 안내와 기본값(환불 수단 · 지금 시각)을 보인다', async () => {
    setup();
    await openDialog();

    const box = dialog();
    expect(box.textContent).toContain(ORDER_NO);
    expect(box.textContent).toContain('이 화면은 환불을 실행하지 않아요');
    expect(box.textContent).toContain('고객에게 환불 완료 알림이 가요');
    expect(box.textContent).toContain(
      '결제한 금액(부가세 포함) 1,821,160원 전액과 같아야 해요.',
    );
    expect((field('환불액 (원)') as HTMLInputElement).value).toBe('');
    expect((field('환불 수단') as HTMLInputElement).value).toBe('계좌이체');
    expect((field('환불 시각') as HTMLInputElement).value).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/,
    );
    expect((field('메모 (선택)') as HTMLTextAreaElement).value).toBe('');
    // 환불액이 첫 입력이라 바로 적을 수 있다
    expect(document.activeElement).toBe(field('환불액 (원)'));
  });

  it('결제 내역에서 결제 금액을 하나로 정할 수 없으면 금액 없이 안내한다', async () => {
    setup({}, succeed, [orderPayment(), orderPayment({ amountKrw: 1000 })]);
    render(<OpsOrderDetailPage />);
    await screen.findAllByText('주문 대금 결제');
    fireEvent.click(triggerIn()!);
    await screen.findByRole('dialog');
    expect(dialog().textContent).toContain(
      '결제한 금액(부가세 포함) 전액과 같아야 해요.',
    );
    expect(dialog().textContent).not.toContain('1,821,160원');
  });

  it('입력이 틀리면 요청 없이 칸마다 알려 주고 첫 오류 칸으로 포커스를 옮긴다', async () => {
    const { calls } = setup();
    await openDialog();

    fill('환불액 (원)', '0');
    fill('환불 수단', '   ');
    fill('환불 시각', '');
    submit();

    const box = dialog();
    expect(box.textContent).toContain('환불액은 0보다 커야 해요.');
    expect(box.textContent).toContain('환불 수단을 입력해주세요.');
    expect(box.textContent).toContain('환불 시각을 입력해주세요.');
    expect(document.activeElement).toBe(field('환불액 (원)'));
    expect(posts(calls)).toHaveLength(0);
  });

  it('취소하면 닫히고, 다시 열면 입력이 비워진다', async () => {
    setup();
    await openDialog();
    fill('환불액 (원)', '123');
    fireEvent.click(within(dialog()).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(triggerIn()!);
    await screen.findByRole('dialog');
    expect((field('환불액 (원)') as HTMLInputElement).value).toBe('');
  });
});

describe('10 환불 완료 기록 성공', () => {
  it('본문과 Idempotency-Key로 보내고, 닫은 뒤 주문 · 결제 · 이력을 다시 받아 환불 내역을 보인다', async () => {
    const { calls } = setup();
    await openDialog();

    fillValid({ amount: '1,821,160', method: '  계좌이체  ' });
    fill('메모 (선택)', '  외부 환불 확인  ');
    submit();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [post] = posts(calls);
    expect(post?.body).toEqual({
      amountKrw: PAID,
      method: '계좌이체',
      refundedAt: '2026-10-23T02:30:00.000Z',
      memo: '외부 환불 확인',
    });
    // 입금 확인 전용 값이 섞이지 않는다
    expect(post?.body).not.toHaveProperty('purpose');
    expect(post?.headers.get('Idempotency-Key')).toBeTruthy();
    expect(posts(calls)).toHaveLength(1);

    expect(
      screen.getByText('1,821,160원 환불 완료를 기록했어요.'),
    ).toBeTruthy();
    await waitFor(() => {
      expect(countCalls(calls, `GET ${PATH}`)).toBe(2);
      expect(countCalls(calls, `GET ${PATH}/payments`)).toBe(2);
      expect(countCalls(calls, `GET ${PATH}/status-events`)).toBe(2);
    });
    // 새 환불 내역이 보이고 버튼 · 대기 안내는 더 이상 없다
    await screen.findByText('주문 대금 환불');
    expect(triggerIn()).toBeNull();
    expect(paymentCard().textContent).not.toContain('환불 대기 중이에요.');
  });

  it('메모를 비우면 메모 없이 보낸다', async () => {
    const { calls } = setup();
    await openDialog();
    fillValid();
    submit();

    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect(posts(calls)[0]?.body).not.toHaveProperty('memo');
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
      name: '기록하는 중',
    });
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(
      within(dialog())
        .getByRole('button', { name: '취소' })
        .hasAttribute('disabled'),
    ).toBe(true);
    // 요청 중 폼을 또 보내거나 Esc로 닫으려 해도 요청은 하나이고 대화상자는 남는다
    fireEvent.submit(dialog().querySelector('form')!);
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeNull();
    expect(posts(calls)).toHaveLength(1);

    release();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts(calls)).toHaveLength(1);
  });
});

describe('10 환불 완료 기록 실패', () => {
  it('결제 금액과 다른 환불액도 그대로 보내고, 서버가 다르다고 하면(400) 환불액 칸에 알린 뒤 열어 둔다. 다음 시도는 새 키로 보낸다', async () => {
    const { calls } = setup({}, (call, state) =>
      (call.body as { amountKrw: number }).amountKrw === PAID
        ? succeed(call, state)
        : apiError(400, 'PAYMENT_AMOUNT_MISMATCH'),
    );
    await openDialog();
    fillValid({ amount: '1000000' });
    submit();

    await within(dialog()).findByText(
      '환불액이 이 주문의 결제 금액(부가세 포함)과 달라요. 전액 환불한 내역을 다시 확인해주세요.',
    );
    expect(posts(calls)[0]?.body).toMatchObject({ amountKrw: 1_000_000 });
    // 입력은 그대로이고, 주문은 바뀐 것이 없어 다시 받지 않는다
    expect((field('환불액 (원)') as HTMLInputElement).value).toBe('1000000');
    expect(countCalls(calls, `GET ${PATH}`)).toBe(1);

    fill('환불액 (원)', String(PAID));
    submit();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const keys = posts(calls).map((call) =>
      call.headers.get('Idempotency-Key'),
    );
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('이미 환불 완료로 기록된 주문(409)이면 닫고 안내하며 최신 내용을 받는다', async () => {
    const { calls } = setup({}, (_call, state) => {
      // 다른 운영자가 먼저 기록했다
      state.order = { ...state.order, paymentStatus: 'REFUNDED' };
      state.payments = [refundRow(), ...state.payments];
      return apiError(409, 'REFUND_NOT_PENDING');
    });
    await openDialog();
    fillValid();
    submit();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      screen.getByText(
        '환불 대기 상태가 아니에요. 이미 환불 완료로 기록됐을 수 있어요. 최신 내용을 불러왔어요.',
      ),
    ).toBeTruthy();
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));
    await screen.findByText('주문 대금 환불');
    expect(triggerIn()).toBeNull();
  });

  it('권한이 없으면(403) 대화상자 안에 알리고 주문은 다시 받지 않는다', async () => {
    const { calls } = setup({}, () => apiError(403, 'FORBIDDEN'));
    await openDialog();
    fillValid();
    submit();

    const alert = await within(dialog()).findByRole('alert');
    expect(alert.textContent).toBe(
      '환불 완료를 기록할 권한이 없어요. 운영자 또는 관리자 계정이 필요해요.',
    );
    expect(countCalls(calls, `GET ${PATH}`)).toBe(1);
  });

  it('서버가 실제 결제액을 확인하지 못하면(500) 일반 문구로 알리고 입력을 둔다', async () => {
    setup({}, () => apiError(500, 'INTERNAL_ERROR'));
    await openDialog();
    fillValid();
    submit();

    const alert = await within(dialog()).findByRole('alert');
    expect(alert.textContent).toBe(
      '환불 완료를 기록하지 못했어요. 잠시 후 다시 시도해주세요.',
    );
    expect((field('환불액 (원)') as HTMLInputElement).value).toBe(String(PAID));
  });

  it('연결이 끊기면 열어 둔 채 알리고 처리 여부를 보려고 다시 받는다. 같은 입력은 같은 키로, 고친 입력은 새 키로 보낸다', async () => {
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

    // 같은 입력으로 다시: 같은 키 (서버가 처리했다면 중복 없이 같은 응답)
    submit();
    await within(dialog()).findByRole('alert');
    await waitFor(() => expect(posts(calls)).toHaveLength(2));
    // 입력을 고치면 새 키
    fill('환불 수단', '무통장 환불');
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

  it('서버가 분명히 거절한 뒤 같은 입력을 다시 보내면 새 키로 보낸다', async () => {
    let denied = true;
    const { calls } = setup({}, (call, state) =>
      denied ? apiError(403, 'FORBIDDEN') : succeed(call, state),
    );
    await openDialog();
    fillValid();
    submit();
    await within(dialog()).findByRole('alert');

    denied = false;
    submit();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const keys = posts(calls).map((call) =>
      call.headers.get('Idempotency-Key'),
    );
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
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

  it('실패 뒤 다시 열면 이전 오류는 지워진다', async () => {
    setup({}, () => apiError(403, 'FORBIDDEN'));
    await openDialog();
    fillValid();
    submit();
    await within(dialog()).findByRole('alert');

    fireEvent.click(within(dialog()).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(triggerIn()!);
    await screen.findByRole('dialog');
    expect(within(dialog()).queryByRole('alert')).toBeNull();
  });
});
