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
const CHARGE = 1_821_160;
const customer = {
  publicId: 'c0ffee00-0000-4000-8000-000000000001',
  name: '김고객',
  email: 'kim@example.com',
  phone: '010-1234-5678',
};
const confirmed = {
  orderNo: ORDER_NO,
  status: 'RECEIVED',
  paymentStatus: 'PAID',
  currency: 'KRW',
  amountKrw: CHARGE,
  method: '계좌이체',
  paidAt: '2026-10-21T02:10:00.000Z',
  confirmedAt: '2026-10-21T02:12:30.000Z',
};
const unpaid = (patch: Partial<OrderDetail> = {}) =>
  orderDetail({
    customer,
    status: 'RECEIVED',
    paymentStatus: 'UNPAID',
    ...patch,
  });
const pageBody = <T,>(items: T[]) =>
  json(200, { items, page: 1, size: 100, total: items.length });

type State = { order: OrderDetail; payments: OrderPayment[] };
type Confirm = (
  call: BackendCall,
  state: State,
) => Response | Promise<Response>;

/** 입금 확인이 성공하면 주문이 PAID가 되고 결제 내역이 생기는 가짜 백엔드 */
const succeed: Confirm = (_call, state) => {
  state.order = { ...state.order, paymentStatus: 'PAID' };
  state.payments = [orderPayment()];
  return json(201, confirmed);
};

function setup(
  initial: Partial<OrderDetail> = {},
  confirm: Confirm = succeed,
  payments: OrderPayment[] = [],
) {
  const state: State = { order: unpaid(initial), payments };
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

const paymentCard = () => screen.getByRole('region', { name: '결제' });
const triggerIn = () =>
  within(paymentCard()).queryByRole('button', { name: '입금 확인' });
const dialog = () => screen.getByRole('dialog', { name: '입금을 확인할까요?' });
const field = (label: string) => within(dialog()).getByLabelText(label);
const posts = (calls: BackendCall[]) =>
  calls.filter((call) => `${call.method} ${call.path}` === CONFIRM);

async function loaded() {
  render(<OpsOrderDetailPage />);
  await screen.findByRole('region', { name: '주문 요약' });
  await screen.findByText('결제 내역이 아직 없어요');
}
async function openDialog() {
  await loaded();
  fireEvent.click(triggerIn()!);
  await screen.findByRole('dialog', { name: '입금을 확인할까요?' });
}
const fill = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });
const submit = () =>
  fireEvent.click(
    within(dialog()).getByRole('button', { name: '입금 확인하기' }),
  );
/** 올바른 입력을 채운다 (입금 시각은 고정) */
function fillValid(patch: { amount?: string; method?: string } = {}) {
  fill('입금액 (원)', patch.amount ?? String(CHARGE));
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

describe('10 입금 확인 버튼', () => {
  it('결제 전(UNPAID)이고 취소 · 반려되지 않은 주문의 결제 카드에 보인다', async () => {
    setup();
    await loaded();
    expect(triggerIn()).not.toBeNull();
  });

  it.each([
    ['결제 완료(PAID)', { paymentStatus: 'PAID' as const }],
    ['환불 대기', { paymentStatus: 'REFUND_REQUESTED' as const }],
    ['환불 완료', { paymentStatus: 'REFUNDED' as const }],
    ['취소된 주문', { status: 'CANCELLED' as const }],
    ['반려된 주문', { status: 'REJECTED' as const }],
  ])('%s 주문에는 버튼이 없다', async (_name, patch) => {
    setup(patch);
    await loaded();
    expect(triggerIn()).toBeNull();
  });

  it('주문 상세가 UNPAID여도 결제 내역에 성공한 주문 대금 기록이 있으면 없다', async () => {
    setup({}, succeed, [orderPayment()]);
    render(<OpsOrderDetailPage />);
    await screen.findByText('주문 대금 결제');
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
      if (pathname.endsWith('/payments')) return pageBody([]);
      if (pathname.endsWith('/status-events')) return pageBody([]);
      return json(200, state.order);
    });
    await returnToTab();
    await screen.findByText(/최신 주문 정보를 확인하지 못했어요/);
    expect(triggerIn()).toBeNull();
  });

  it('고객용 결제 안내는 여전히 보이지 않는다', async () => {
    setup();
    await loaded();
    expect(paymentCard().textContent).not.toContain('결제할 금액');
  });
});

describe('10 입금 확인 대화상자', () => {
  it('주문번호 · 청구 금액 안내와 기본값(결제 수단 · 지금 시각)을 보인다', async () => {
    setup();
    await openDialog();

    const box = dialog();
    expect(box.textContent).toContain(ORDER_NO);
    expect(box.textContent).toContain('고객에게 결제 확인 알림이 가요');
    expect(box.textContent).toContain(
      '청구 금액(부가세 포함) 1,821,160원과 같아야 해요.',
    );
    expect((field('입금액 (원)') as HTMLInputElement).value).toBe('');
    expect((field('결제 수단') as HTMLInputElement).value).toBe('계좌이체');
    expect((field('입금 시각') as HTMLInputElement).value).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/,
    );
    expect((field('메모 (선택)') as HTMLTextAreaElement).value).toBe('');
    // 입금액이 첫 입력이라 바로 적을 수 있다
    expect(document.activeElement).toBe(field('입금액 (원)'));
  });

  it('입력이 틀리면 요청 없이 칸마다 알려 주고 첫 오류 칸으로 포커스를 옮긴다', async () => {
    const { calls } = setup();
    await openDialog();

    fill('입금액 (원)', '0');
    fill('결제 수단', '   ');
    fill('입금 시각', '');
    submit();

    const box = dialog();
    expect(box.textContent).toContain('입금액은 0보다 커야 해요.');
    expect(box.textContent).toContain('결제 수단을 입력해주세요.');
    expect(box.textContent).toContain('입금 시각을 입력해주세요.');
    expect(document.activeElement).toBe(field('입금액 (원)'));
    expect(posts(calls)).toHaveLength(0);
  });

  it('입금액이 숫자가 아니거나 비어 있으면 안내한다', async () => {
    const { calls } = setup();
    await openDialog();

    submit();
    expect(dialog().textContent).toContain('입금액을 입력해주세요.');
    fill('입금액 (원)', '백만원');
    submit();
    expect(dialog().textContent).toContain('입금액은 숫자만 입력해주세요.');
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

describe('10 입금 확인 성공', () => {
  it('ORDER 목적 본문과 Idempotency-Key로 보내고, 닫은 뒤 주문 · 결제 · 이력을 다시 받는다', async () => {
    const { calls } = setup();
    await openDialog();

    fillValid({ amount: '1,821,160', method: '  계좌이체  ' });
    fill('메모 (선택)', '  입금자명 확인  ');
    submit();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [post] = posts(calls);
    expect(post?.body).toEqual({
      amountKrw: CHARGE,
      method: '계좌이체',
      paidAt: '2026-10-21T02:10:00.000Z',
      purpose: 'ORDER',
      memo: '입금자명 확인',
    });
    expect(post?.headers.get('Idempotency-Key')).toBeTruthy();
    expect(posts(calls)).toHaveLength(1);

    expect(screen.getByText('1,821,160원 입금을 확인했어요.')).toBeTruthy();
    await waitFor(() => {
      expect(countCalls(calls, `GET ${PATH}`)).toBe(2);
      expect(countCalls(calls, `GET ${PATH}/payments`)).toBe(2);
      expect(countCalls(calls, `GET ${PATH}/status-events`)).toBe(2);
    });
    // 새 결제 내역이 보이고 입금 확인 버튼은 더 이상 없다
    await screen.findByText('주문 대금 결제');
    expect(triggerIn()).toBeNull();
  });

  it('자동 제작 대기가 켜져 응답의 주문 상태가 QUEUED면 알림에 그 사실을 덧붙이고, 다시 받은 상세의 제작 대기 상태와 다음 처리 버튼을 보인다', async () => {
    const { calls } = setup({}, (_call, state) => {
      // 서버가 입금 확인과 같은 요청에서 RECEIVED → REVIEWING → QUEUED까지 넘겼다
      state.order = { ...state.order, paymentStatus: 'PAID', status: 'QUEUED' };
      state.payments = [orderPayment()];
      return json(201, { ...confirmed, status: 'QUEUED' });
    });
    await openDialog();
    fillValid();
    submit();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      screen.getByText(
        '1,821,160원 입금을 확인했어요. 자동 제작 대기 설정에 따라 제작 대기로 넘어갔어요.',
      ),
    ).toBeTruthy();
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));
    // 상태는 응답이 아니라 다시 받은 주문 상세로 보인다
    await waitFor(() =>
      expect(
        within(screen.getByRole('region', { name: '주문 요약' })).getByText(
          'QUEUED',
        ),
      ).toBeTruthy(),
    );
    expect(
      within(screen.getByRole('region', { name: '주문 처리' })).getByRole(
        'button',
        { name: '출력 시작' },
      ),
    ).toBeTruthy();
    expect(triggerIn()).toBeNull();
  });

  it('자동 제작 대기가 꺼져 있거나 대상이 아니라 응답의 주문 상태가 그대로면 알림에 덧붙이지 않는다', async () => {
    setup(); // succeed: 응답 status RECEIVED
    await openDialog();
    fillValid();
    submit();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('1,821,160원 입금을 확인했어요.')).toBeTruthy();
    expect(document.body.textContent).not.toContain(
      '자동 제작 대기 설정에 따라',
    );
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
      name: '확인하는 중',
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

describe('10 입금 확인 실패', () => {
  it('청구 금액과 다른 입금액도 그대로 보내고, 서버가 다르다고 하면(400) 입금액 칸에 알린 뒤 열어 둔다. 다음 시도는 새 키로 보낸다', async () => {
    const { calls } = setup({}, (call, state) =>
      (call.body as { amountKrw: number }).amountKrw === CHARGE
        ? succeed(call, state)
        : apiError(400, 'PAYMENT_AMOUNT_MISMATCH'),
    );
    await openDialog();
    fillValid({ amount: '1821159' });
    submit();

    await within(dialog()).findByText(
      '입금액이 이 주문의 청구 금액(부가세 포함)과 달라요. 입금 내역을 다시 확인해주세요.',
    );
    expect(posts(calls)[0]?.body).toMatchObject({ amountKrw: 1_821_159 });
    // 입력은 그대로이고, 주문은 바뀐 것이 없어 다시 받지 않는다
    expect((field('입금액 (원)') as HTMLInputElement).value).toBe('1821159');
    expect(countCalls(calls, `GET ${PATH}`)).toBe(1);

    fill('입금액 (원)', String(CHARGE));
    submit();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const keys = posts(calls).map((call) =>
      call.headers.get('Idempotency-Key'),
    );
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('이미 확인된 주문(409)이면 닫고 안내하며 최신 내용을 받는다', async () => {
    const { calls } = setup({}, (_call, state) => {
      // 다른 운영자가 먼저 확인했다
      state.order = { ...state.order, paymentStatus: 'PAID' };
      state.payments = [orderPayment()];
      return apiError(409, 'PAYMENT_ALREADY_CONFIRMED');
    });
    await openDialog();
    fillValid();
    submit();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      screen.getByText(
        '이미 입금이 확인된 주문이에요. 최신 내용을 불러왔어요.',
      ),
    ).toBeTruthy();
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));
    await screen.findByText('주문 대금 결제');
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

    const alert = await within(dialog()).findByRole('alert');
    expect(alert.textContent).toBe(
      '입금을 확인하지 못했어요. 잠시 후 다시 시도해주세요.',
    );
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
