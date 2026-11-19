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
import type { OrderDetail } from '@/features/orders/api/order-detail-api';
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
const PENDING_REMAKE: OrderDetail['remakeCharge'] = {
  totalKrw: 100_000,
  vatKrw: 10_000,
  paidKrw: 0,
  pending: true,
  dueDate: '2026-11-20',
};
const pageBody = <T,>(items: T[]) =>
  json(200, { items, page: 1, size: 100, total: items.length });

type State = { order: OrderDetail };
type Change = (call: BackendCall, state: State) => Response | Promise<Response>;

/** 요청한 상태로 바뀌는 가짜 서버 (201 applied) */
const apply: Change = (call, state) => {
  const toStatus = (call.body as { toStatus: OrderDetail['status'] }).toStatus;
  const fromStatus = state.order.status;
  state.order = { ...state.order, status: toStatus };
  return json(201, {
    seq: 2,
    fromStatus,
    toStatus,
    applied: true,
    recordedAt: '2026-11-06T05:00:00Z',
  });
};

function setup(initial: Partial<OrderDetail>, change: Change = apply) {
  const state: State = {
    order: orderDetail({ customer, paymentStatus: 'PAID', ...initial }),
  };
  const calls = fakeBackend({
    [`GET ${PATH}`]: () => json(200, state.order),
    [`GET ${PATH}/status-events`]: () => pageBody([statusEvent(1)]),
    [`GET ${PATH}/payments`]: () => pageBody([]),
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
const button = (name: string) =>
  within(card()!).queryByRole('button', { name });
const posts = (calls: BackendCall[]) =>
  calls.filter((call) => `${call.method} ${call.path}` === CHANGE);
const dialog = (name: string) => screen.getByRole('dialog', { name });
const confirm = (title: string, name: string) =>
  fireEvent.click(within(dialog(title)).getByRole('button', { name }));

const PRINT = {
  open: '출력 시작',
  title: '출력을 시작할까요?',
  ok: '출력 시작하기',
};
const COMPLETE = {
  open: '제작 완료',
  title: '제작을 완료 처리할까요?',
  ok: '제작 완료하기',
};
const SHIP = { open: '출고', title: '출고 처리할까요?', ok: '출고하기' };
type Step = typeof PRINT;

async function loaded() {
  render(<OpsOrderDetailPage />);
  await screen.findByRole('region', { name: '주문 요약' });
  await screen.findByText('결제 내역이 아직 없어요');
}
async function open(step: Step) {
  await loaded();
  fireEvent.click(button(step.open)!);
  await screen.findByRole('dialog', { name: step.title });
}
const run = (step: Step) => confirm(step.title, step.ok);

describe('10 제작 진행 버튼', () => {
  it.each([
    ['QUEUED', PRINT],
    ['PRINTING', COMPLETE],
    ['COMPLETED', SHIP],
  ] as const)(
    '%s 주문에는 다음 한 단계 버튼만 보인다',
    async (status, step) => {
      setup({ status });
      await loaded();
      for (const other of [PRINT, COMPLETE, SHIP]) {
        expect(button(other.open) !== null).toBe(other === step);
      }
      // 검토 시작 · 제작 대기 전환은 이 상태에서 나오지 않는다
      expect(button('검토 시작')).toBeNull();
      expect(button('제작 대기로 전환')).toBeNull();
    },
  );

  it('출고된 주문에는 카드가 없다', async () => {
    setup({ status: 'SHIPPED' });
    await loaded();
    expect(card()).toBeNull();
  });

  it('제작 대기 주문이어도 재제작 추가 청구가 미납이면 출력 시작 대신 이유를 안내한다', async () => {
    setup({ status: 'QUEUED', remakeCharge: PENDING_REMAKE });
    await loaded();
    expect(button(PRINT.open)).toBeNull();
    expect(card()!.textContent).toContain(
      '재제작 추가 청구의 입금이 확인된 뒤 출력할 수 있어요.',
    );
  });

  it('재제작 청구가 미납이어도 제작 중 · 제작 완료 주문의 다음 버튼은 막지 않는다', async () => {
    setup({ status: 'PRINTING', remakeCharge: PENDING_REMAKE });
    await loaded();
    expect(button(COMPLETE.open)).not.toBeNull();
  });
});

describe('10 제작 진행 확인 대화상자', () => {
  it('처음 출력하는 주문(출력 시작 시각 없음)의 출력 시작: 취소할 수 없게 된다는 경고를 보이고, 취소하면 요청 없이 닫힌다', async () => {
    const { calls } = setup({ status: 'QUEUED', printingStartedAt: null });
    await open(PRINT);

    const box = dialog(PRINT.title);
    expect(box.textContent).toContain(ORDER_NO);
    expect(box.textContent).toContain(
      '제작 대기(QUEUED)에서 제작 중(PRINTING)으로 바뀌어요',
    );
    expect(box.textContent).toContain('더 이상 취소할 수 없어요');
    fireEvent.click(within(box).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts(calls)).toHaveLength(0);
  });

  it('재제작 되돌림으로 다시 제작 대기가 된 주문(이미 출력한 적 있음)에는 취소 불가 경고를 보이지 않는다', async () => {
    setup({ status: 'QUEUED', printingStartedAt: '2026-10-21T01:00:00Z' });
    await open(PRINT);
    const text = dialog(PRINT.title).textContent;
    expect(text).toContain(
      '제작 대기(QUEUED)에서 제작 중(PRINTING)으로 바뀌어요',
    );
    expect(text).toContain('되돌리려면 재제작으로 처리해야 해요');
    // 대화상자 전체에는 `취소` 버튼 글자가 있어 경고 문장만 확인한다
    expect(text).not.toContain('더 이상 취소할 수 없어요');
  });

  it('출고: 더 바꿀 수 없다는 경고를 보인다', async () => {
    setup({ status: 'COMPLETED' });
    await open(SHIP);
    expect(dialog(SHIP.title).textContent).toContain(
      '더 이상 상태를 바꿀 수 없어요',
    );
  });
});

describe('10 제작 진행 성공', () => {
  it.each([
    ['QUEUED', PRINT, 'PRINTING', '출력을 시작했어요.'],
    ['PRINTING', COMPLETE, 'COMPLETED', '제작 완료로 처리했어요.'],
    ['COMPLETED', SHIP, 'SHIPPED', '출고 처리했어요.'],
  ] as const)(
    '%s에서 toStatus %s로 보내고 Idempotency-Key를 붙인 뒤 주문 · 결제 · 이력을 다시 받는다',
    async (status, step, toStatus, message) => {
      const { calls } = setup({ status });
      await open(step);
      run(step);

      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      const post = posts(calls)[0];
      expect(post?.body).toEqual({ toStatus });
      expect(post?.headers.get('Idempotency-Key')).toBeTruthy();
      expect(posts(calls)).toHaveLength(1);
      expect(screen.getByText(message)).toBeTruthy();
      await waitFor(() => {
        expect(countCalls(calls, `GET ${PATH}`)).toBe(2);
        expect(countCalls(calls, `GET ${PATH}/payments`)).toBe(2);
        expect(countCalls(calls, `GET ${PATH}/status-events`)).toBe(2);
      });
      // 새 상태의 배지
      await waitFor(() =>
        expect(
          within(screen.getByRole('region', { name: '주문 요약' })).getByText(
            toStatus,
          ),
        ).toBeTruthy(),
      );
    },
  );

  it('제작 대기부터 출고까지 한 단계씩만 이어지고, 출고 뒤에는 버튼이 없다', async () => {
    const { calls } = setup({ status: 'QUEUED' });
    await loaded();

    for (const [step, next] of [
      [PRINT, COMPLETE],
      [COMPLETE, SHIP],
    ] as const) {
      fireEvent.click(button(step.open)!);
      await screen.findByRole('dialog', { name: step.title });
      run(step);
      await waitFor(() => expect(button(next.open)).not.toBeNull());
      // 이전 단계 버튼은 사라졌다
      expect(button(step.open)).toBeNull();
    }
    fireEvent.click(button(SHIP.open)!);
    await screen.findByRole('dialog', { name: SHIP.title });
    run(SHIP);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(4));
    expect(button(SHIP.open)).toBeNull();
    expect(button(PRINT.open)).toBeNull();
    expect(button(COMPLETE.open)).toBeNull();
    expect(screen.getByText('출고 처리했어요.')).toBeTruthy();
    expect(posts(calls).map((call) => call.body)).toEqual([
      { toStatus: 'PRINTING' },
      { toStatus: 'COMPLETED' },
      { toStatus: 'SHIPPED' },
    ]);
  });

  it('제작 중 보고가 먼저 와 있어(MES 등, 200 DUPLICATE) 이미 그 상태라고 알리고 다음 단계 버튼이 나온다', async () => {
    const { calls, state } = setup({ status: 'QUEUED' }, () =>
      json(200, {
        seq: 3,
        fromStatus: 'PRINTING',
        toStatus: 'PRINTING',
        applied: false,
        notAppliedReason: 'DUPLICATE',
        recordedAt: '2026-11-06T05:00:00Z',
      }),
    );
    await open(PRINT);
    // 대화상자를 열어 둔 사이 다른 곳에서 출력이 시작됐고, 탭 재방문 재조회로 화면도 PRINTING이 됐다
    state.order = { ...state.order, status: 'PRINTING' };
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6_000);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));

    run(PRINT);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      screen.getByText(
        '이미 제작 중(PRINTING) 상태예요. 최신 내용을 불러왔어요.',
      ),
    ).toBeTruthy();
    await waitFor(() => expect(button(COMPLETE.open)).not.toBeNull());
  });
});

describe('10 제작 진행 실패', () => {
  it('재제작 청구가 미납인데 서버가 거절하면(409 PAYMENT_REQUIRED, REMAKE_CHARGE) 닫고 안내하며, 최신 내용에서 출력 시작 버튼이 사라진다', async () => {
    const { calls } = setup({ status: 'QUEUED' }, (_call, state) => {
      // 화면이 받기 전에 재제작 추가 청구가 생겼다
      state.order = { ...state.order, remakeCharge: PENDING_REMAKE };
      return json(409, {
        error: {
          code: 'PAYMENT_REQUIRED',
          message: 'x',
          details: { reason: 'REMAKE_CHARGE' },
        },
      });
    });
    await open(PRINT);
    run(PRINT);

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      screen.getByText(
        '재제작 추가 청구의 입금이 확인되지 않아 출력할 수 없어요. 입금을 확인한 뒤 다시 해주세요. 최신 내용을 불러왔어요.',
      ),
    ).toBeTruthy();
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));
    await waitFor(() => expect(button(PRINT.open)).toBeNull());
    expect(card()!.textContent).toContain(
      '재제작 추가 청구의 입금이 확인된 뒤 출력할 수 있어요.',
    );
  });

  it('단계를 건너뛰는 요청이 되면(409 INVALID_STATUS_TRANSITION) 닫고 안내하며, 최신 상태의 다음 버튼이 나온다', async () => {
    // 화면은 제작 대기인데 제작 시스템(MES)이 이미 제작 완료까지 보고했다
    const { calls } = setup({ status: 'QUEUED' }, (_call, state) => {
      state.order = { ...state.order, status: 'COMPLETED' };
      return apiError(409, 'INVALID_STATUS_TRANSITION');
    });
    await open(PRINT);
    run(PRINT);

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      screen.getByText(
        '주문 상태가 바뀌어 지금은 이 처리를 할 수 없어요. 최신 내용을 불러왔어요.',
      ),
    ).toBeTruthy();
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));
    await waitFor(() => expect(button(SHIP.open)).not.toBeNull());
    expect(button(PRINT.open)).toBeNull();
  });

  it('이미 출고돼 끝난 주문을 바꾸려 하면(409) 닫고 안내하며 카드의 버튼이 모두 사라진다', async () => {
    const { calls } = setup({ status: 'COMPLETED' }, (_call, state) => {
      state.order = { ...state.order, status: 'CANCELLED' };
      return apiError(409, 'INVALID_STATUS_TRANSITION');
    });
    await open(SHIP);
    run(SHIP);

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));
    await waitFor(() => expect(button(SHIP.open)).toBeNull());
    expect(card()!.textContent).toContain('주문 상태가 바뀌어');
  });

  it('권한이 없으면(403) 대화상자 안에 알린다', async () => {
    const { calls } = setup({ status: 'PRINTING' }, () =>
      apiError(403, 'FORBIDDEN'),
    );
    await open(COMPLETE);
    run(COMPLETE);

    const alert = await within(dialog(COMPLETE.title)).findByRole('alert');
    expect(alert.textContent).toBe(
      '상태를 바꿀 권한이 없어요. 운영자 또는 관리자 계정이 필요해요.',
    );
    expect(countCalls(calls, `GET ${PATH}`)).toBe(1);
  });

  it('연결이 끊기면 열어 둔 채 알리고, 다시 누르면 같은 키로 보낸다', async () => {
    let connected = false;
    const { calls } = setup({ status: 'PRINTING' }, (call, state) => {
      if (!connected) throw new TypeError('Failed to fetch');
      return apply(call, state);
    });
    await open(COMPLETE);
    run(COMPLETE);

    const alert = await within(dialog(COMPLETE.title)).findByRole('alert');
    expect(alert.textContent).toContain('서버에 연결할 수 없어요.');
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));
    connected = true;
    run(COMPLETE);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const keys = posts(calls).map((call) =>
      call.headers.get('Idempotency-Key'),
    );
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it('요청 중에는 버튼이 잠기고 중복 요청이 막힌다', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { calls } = setup({ status: 'COMPLETED' }, async (call, state) => {
      await gate;
      return apply(call, state);
    });
    await open(SHIP);
    run(SHIP);

    const box = dialog(SHIP.title);
    const busy = await within(box).findByRole('button', {
      name: '출고하는 중',
    });
    expect(busy.hasAttribute('disabled')).toBe(true);
    fireEvent.click(busy);
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeNull();
    expect(posts(calls)).toHaveLength(1);

    release();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts(calls)).toHaveLength(1);
  });
});
