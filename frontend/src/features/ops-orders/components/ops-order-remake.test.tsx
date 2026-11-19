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
import {
  CATALOG,
  orderDetail,
  orderItem,
} from '@/features/orders/utils/test-order';
import { operatorDfmRuleName } from '@/features/quotes/utils/quote-sheet';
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
const FIRST = 'ORD-261020-0003-01';
const SECOND = 'ORD-261020-0003-02';
const TITLE = '재제작으로 되돌릴까요?';
const customer = {
  publicId: 'c0ffee00-0000-4000-8000-000000000001',
  name: '김고객',
  email: 'kim@example.com',
  phone: '010-1234-5678',
};
const pageBody = <T,>(items: T[]) =>
  json(200, { items, page: 1, size: 100, total: items.length });

type State = { order: OrderDetail };
type Change = (call: BackendCall, state: State) => Response | Promise<Response>;
type Body = {
  toStatus: string;
  reason?: string;
  fault?: 'COMPANY' | 'CUSTOMER';
  itemNos?: string[];
  remakeChargeKrw?: number;
};

/** 되돌림이 성공하면 주문이 제작 대기로 돌아가고, 고객 귀책이면 미납 청구가 생기는 가짜 서버 */
const rollback: Change = (call, state) => {
  const body = call.body as Body;
  const fromStatus = state.order.status;
  state.order = {
    ...state.order,
    status: 'QUEUED',
    remakeCount: state.order.remakeCount + 1,
    ...(body.fault === 'CUSTOMER' && {
      remakeCharge: {
        totalKrw: body.remakeChargeKrw ?? 1_655_600,
        vatKrw: 165_560,
        paidKrw: 0,
        pending: true,
        dueDate: '2026-11-17',
      },
    }),
  };
  return json(201, {
    seq: 3,
    fromStatus,
    toStatus: 'QUEUED',
    applied: true,
    recordedAt: '2026-11-09T05:00:00Z',
  });
};

function setup(initial: Partial<OrderDetail> = {}, change: Change = rollback) {
  const state: State = {
    order: orderDetail({
      customer,
      status: 'PRINTING',
      paymentStatus: 'PAID',
      ...initial,
    }),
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
const remakeButton = () =>
  card()
    ? within(card()!).queryByRole('button', { name: '재제작으로 되돌리기' })
    : null;
const dialog = () => screen.getByRole('dialog', { name: TITLE });
const posts = (calls: BackendCall[]) =>
  calls.filter((call) => `${call.method} ${call.path}` === CHANGE);
const radio = (name: RegExp) => within(dialog()).getByRole('radio', { name });
const itemBox = (name: RegExp) =>
  within(dialog()).getByRole('checkbox', { name });
const submit = () =>
  fireEvent.click(
    within(dialog()).getByRole('button', { name: '재제작으로 되돌리기' }),
  );
const writeReason = (value: string) =>
  fireEvent.change(within(dialog()).getByLabelText('되돌림 사유 (필수)'), {
    target: { value },
  });
const writeCharge = (value: string) =>
  fireEvent.change(
    within(dialog()).getByLabelText('추가 청구액 (원, 공급가, 선택)'),
    { target: { value } },
  );

async function loaded() {
  render(<OpsOrderDetailPage />);
  await screen.findByRole('region', { name: '주문 요약' });
  await screen.findByText('결제 내역이 아직 없어요');
}
async function openDialog() {
  await loaded();
  fireEvent.click(remakeButton()!);
  await screen.findByRole('dialog', { name: TITLE });
}
/** 사유와 귀책을 채운다 */
function fillValid(fault: RegExp = /^회사 귀책/) {
  writeReason('  층 분리 불량  ');
  fireEvent.click(radio(fault));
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

describe('10 재제작 되돌리기 버튼', () => {
  it.each([
    ['제작 중', 'PRINTING' as const],
    ['제작 완료', 'COMPLETED' as const],
  ])('%s 주문의 주문 처리 카드에 보인다', async (_name, status) => {
    setup({ status });
    await loaded();
    expect(remakeButton()).not.toBeNull();
  });

  it.each([
    ['접수', 'RECEIVED' as const],
    ['확인 중', 'REVIEWING' as const],
    ['제작 대기', 'QUEUED' as const],
    ['출고', 'SHIPPED' as const],
    ['취소', 'CANCELLED' as const],
    ['반려', 'REJECTED' as const],
  ])('%s 주문에는 없다', async (_name, status) => {
    setup({ status });
    await loaded();
    expect(remakeButton()).toBeNull();
  });

  it('주문 상세를 다시 받다 실패해 최신이 아니면 숨긴다', async () => {
    const { state } = setup();
    await loaded();
    expect(remakeButton()).not.toBeNull();

    vi.stubGlobal('fetch', async (input: string) => {
      const { pathname } = new URL(input, 'http://localhost');
      if (pathname === PATH) return apiError(500, 'INTERNAL_ERROR');
      if (pathname.endsWith('/payments')) return pageBody([]);
      if (pathname.endsWith('/status-events')) return pageBody([]);
      return json(200, state.order);
    });
    await returnToTab();
    await screen.findByText(/최신 주문 정보를 확인하지 못했어요/);
    expect(remakeButton()).toBeNull();
  });

  it('제작 완료 같은 다음 단계 버튼과 함께 보인다', async () => {
    setup();
    await loaded();
    expect(
      within(card()!).getByRole('button', { name: '제작 완료' }),
    ).toBeTruthy();
    expect(remakeButton()).not.toBeNull();
  });
});

describe('10 재제작 대화상자', () => {
  it('상태 변화를 안내하고 기본값(전 품목 선택, 귀책 미선택)을 보인다', async () => {
    setup();
    await openDialog();

    const box = dialog();
    expect(box.textContent).toContain(ORDER_NO);
    expect(box.textContent).toContain('제작 중(PRINTING)');
    expect(box.textContent).toContain('제작 대기(QUEUED)');
    expect(box.textContent).toContain('재제작 횟수가 1 늘어요');
    expect(
      (within(box).getByLabelText('되돌림 사유 (필수)') as HTMLTextAreaElement)
        .value,
    ).toBe('');
    expect((radio(/^회사 귀책/) as HTMLInputElement).checked).toBe(false);
    expect((radio(/^고객 귀책/) as HTMLInputElement).checked).toBe(false);
    expect((itemBox(/bracket_v3\.stl/) as HTMLInputElement).checked).toBe(true);
    expect((itemBox(/cover_plate\.stl/) as HTMLInputElement).checked).toBe(
      true,
    );
    expect(box.textContent).toContain('재제작할 품목 (2/2)');
    // 추가 청구액은 고객 귀책을 골라야 나온다
    expect(within(box).queryByLabelText(/추가 청구액/)).toBeNull();
    // 사유 칸이 첫 입력이라 바로 적을 수 있다
    expect(document.activeElement).toBe(
      within(box).getByLabelText('되돌림 사유 (필수)'),
    );
  });

  it('품목마다 재제작 횟수와 DFM 경고 동의를 보여 준다', async () => {
    setup({
      items: [
        orderItem({
          acknowledgedWarnRules: ['OVERHANG'],
          remakeCount: 1,
        }),
        orderItem({ itemNo: SECOND, fileName: 'cover_plate.stl' }),
      ],
    });
    await openDialog();

    const first = itemBox(/bracket_v3\.stl/).closest('label')!.textContent;
    expect(first).toContain(FIRST);
    expect(first).toContain('재제작 1회');
    expect(first).toContain(
      `DFM 경고 동의: ${operatorDfmRuleName('OVERHANG')}`,
    );
    const second = itemBox(/cover_plate\.stl/).closest('label')!.textContent;
    expect(second).toContain('재제작 0회');
    expect(second).not.toContain('DFM 경고 동의');
  });

  it('고객 귀책을 고르면 추가 청구액 칸이 나오고, 비우면 고른 품목 합계를 안내한다', async () => {
    setup();
    await openDialog();

    fireEvent.click(radio(/^고객 귀책/));
    const box = dialog();
    expect(box.textContent).toContain(
      '비우면 고른 품목의 합계 1,655,600원을 청구해요.',
    );
    // 품목을 줄이면 안내 합계도 줄어든다
    fireEvent.click(itemBox(/bracket_v3\.stl/));
    expect(box.textContent).toContain(
      '비우면 고른 품목의 합계 655,600원을 청구해요.',
    );
    expect(box.textContent).toContain('재제작할 품목 (1/2)');
    // 회사 귀책으로 바꾸면 칸이 사라진다
    fireEvent.click(radio(/^회사 귀책/));
    expect(within(box).queryByLabelText(/추가 청구액/)).toBeNull();
  });

  it('입력이 틀리면 요청 없이 칸마다 알려 주고 첫 오류 칸으로 포커스를 옮긴다', async () => {
    const { calls } = setup();
    await openDialog();

    writeReason('   ');
    fireEvent.click(itemBox(/bracket_v3\.stl/));
    fireEvent.click(itemBox(/cover_plate\.stl/));
    submit();

    const box = dialog();
    expect(box.textContent).toContain('되돌림 사유를 입력해주세요.');
    expect(box.textContent).toContain('귀책을 선택해주세요.');
    expect(box.textContent).toContain('재제작할 품목을 골라주세요.');
    expect(document.activeElement).toBe(
      within(box).getByLabelText('되돌림 사유 (필수)'),
    );
    expect(posts(calls)).toHaveLength(0);
  });

  it('추가 청구액이 숫자가 아니면 막는다', async () => {
    const { calls } = setup();
    await openDialog();
    fillValid(/^고객 귀책/);
    writeCharge('삼만원');
    submit();

    expect(dialog().textContent).toContain(
      '추가 청구액은 숫자만 입력해주세요.',
    );
    expect(posts(calls)).toHaveLength(0);
  });

  it('취소하면 요청 없이 닫히고, 다시 열면 입력이 비워진다', async () => {
    const { calls } = setup();
    await openDialog();
    writeReason('임시');
    fireEvent.click(radio(/^고객 귀책/));
    fireEvent.click(within(dialog()).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts(calls)).toHaveLength(0);

    fireEvent.click(remakeButton()!);
    await screen.findByRole('dialog', { name: TITLE });
    expect(
      (
        within(dialog()).getByLabelText(
          '되돌림 사유 (필수)',
        ) as HTMLTextAreaElement
      ).value,
    ).toBe('');
    expect((radio(/^고객 귀책/) as HTMLInputElement).checked).toBe(false);
  });
});

describe('10 재제작 되돌림 성공', () => {
  it('회사 귀책: 전 품목이면 itemNos와 청구액 없이 보내고, 닫은 뒤 주문 · 결제 · 이력을 다시 받는다', async () => {
    const { calls } = setup({ status: 'COMPLETED' });
    await openDialog();
    fillValid(/^회사 귀책/);
    submit();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [post] = posts(calls);
    expect(post?.body).toEqual({
      toStatus: 'QUEUED',
      reason: '층 분리 불량',
      fault: 'COMPANY',
    });
    expect(post?.headers.get('Idempotency-Key')).toBeTruthy();
    expect(posts(calls)).toHaveLength(1);

    expect(
      screen.getByText(
        '재제작으로 되돌렸어요. 제작 대기에서 다시 출력할 수 있어요.',
      ),
    ).toBeTruthy();
    await waitFor(() => {
      expect(countCalls(calls, `GET ${PATH}`)).toBe(2);
      expect(countCalls(calls, `GET ${PATH}/payments`)).toBe(2);
      expect(countCalls(calls, `GET ${PATH}/status-events`)).toBe(2);
    });
    // 제작 대기가 됐으니 출력 시작이 이어서 나오고 되돌리기 버튼은 없다
    await within(card()!).findByRole('button', { name: '출력 시작' });
    expect(remakeButton()).toBeNull();
  });

  it('고객 귀책: 일부 품목과 청구액을 함께 보내고, 미납 청구면 출력 시작 대신 안내가 나온다', async () => {
    const { calls } = setup();
    await openDialog();
    fillValid(/^고객 귀책/);
    fireEvent.click(itemBox(/bracket_v3\.stl/));
    writeCharge(' 30,000 ');
    submit();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts(calls)[0]?.body).toEqual({
      toStatus: 'QUEUED',
      reason: '층 분리 불량',
      fault: 'CUSTOMER',
      itemNos: [SECOND],
      remakeChargeKrw: 30_000,
    });
    expect(
      screen.getByText(
        '재제작으로 되돌렸어요. 고객에게 추가 청구와 새 예상 납기 안내가 가요.',
      ),
    ).toBeTruthy();
    await within(card()!).findByText(
      '재제작 추가 청구의 입금이 확인된 뒤 출력할 수 있어요.',
    );
    expect(
      within(card()!).queryByRole('button', { name: '출력 시작' }),
    ).toBeNull();
  });

  it('고객 귀책에서 청구액을 비우면 보내지 않고, 0은 그대로 보낸다', async () => {
    const { calls } = setup();
    await openDialog();
    fillValid(/^고객 귀책/);
    submit();
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect(posts(calls)[0]?.body).not.toHaveProperty('remakeChargeKrw');
  });

  it('청구액 0은 청구 없이 되돌린다는 뜻으로 그대로 보낸다', async () => {
    const { calls } = setup();
    await openDialog();
    fillValid(/^고객 귀책/);
    writeCharge('0');
    submit();
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect(posts(calls)[0]?.body).toMatchObject({ remakeChargeKrw: 0 });
  });

  it('회사 귀책으로 바꾸면 앞서 적은 청구액은 보내지 않는다', async () => {
    const { calls } = setup();
    await openDialog();
    fillValid(/^고객 귀책/);
    writeCharge('30000');
    fireEvent.click(radio(/^회사 귀책/));
    submit();
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect(posts(calls)[0]?.body).toEqual({
      toStatus: 'QUEUED',
      reason: '층 분리 불량',
      fault: 'COMPANY',
    });
  });

  it('성공한 직후에는 새 상세가 오기 전에 같은 상태에서 다시 되돌릴 수 없다', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    setup({}, rollback);
    // 성공 뒤 첫 재조회를 붙잡아 새 상세가 오기 전 상태를 만든다
    await openDialog();
    fillValid();
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const { pathname } = new URL(input, 'http://localhost');
      if (init?.method === 'POST')
        return json(201, {
          seq: 3,
          fromStatus: 'PRINTING',
          toStatus: 'QUEUED',
          applied: true,
          recordedAt: '2026-11-09T05:00:00Z',
        });
      await gate;
      if (pathname.endsWith('/payments') || pathname.endsWith('/status-events'))
        return pageBody([]);
      return json(200, orderDetail({ customer, status: 'PRINTING' }));
    });
    submit();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(remakeButton()).toBeNull();
    release();
    await settle();
  });

  it('다른 운영자가 먼저 되돌렸으면(200 DUPLICATE) 이미 제작 대기라고 알리고 최신 내용을 받는다', async () => {
    const { calls } = setup({}, (_call, state) => {
      state.order = { ...state.order, status: 'QUEUED' };
      return json(200, {
        seq: 3,
        fromStatus: 'QUEUED',
        toStatus: 'QUEUED',
        applied: false,
        notAppliedReason: 'DUPLICATE',
        recordedAt: '2026-11-09T05:00:00Z',
      });
    });
    await openDialog();
    fillValid();
    submit();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      screen.getByText(
        '이미 제작 대기(QUEUED) 상태예요. 최신 내용을 불러왔어요.',
      ),
    ).toBeTruthy();
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));
  });

  it('요청 중에는 버튼이 잠기고 중복 요청 · 닫기가 막힌다', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { calls } = setup({}, async (call, state) => {
      await gate;
      return rollback(call, state);
    });
    await openDialog();
    fillValid();
    submit();

    const button = await within(dialog()).findByRole('button', {
      name: '되돌리는 중',
    });
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(
      within(dialog())
        .getByRole('button', { name: '취소' })
        .hasAttribute('disabled'),
    ).toBe(true);
    fireEvent.submit(dialog().querySelector('form')!);
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeNull();
    expect(posts(calls)).toHaveLength(1);

    release();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts(calls)).toHaveLength(1);
  });
});

describe('10 재제작 되돌림 실패', () => {
  const validation = (path: string) =>
    apiError(400, 'VALIDATION_FAILED', {
      fields: [{ path, reason: '서버 문구' }],
    });

  it('서버가 사유 · 청구액이 틀렸다고 하면(400) 그 칸에 알리고 열어 둔다. 상태가 바뀐 것으로 닫지 않는다', async () => {
    const { calls } = setup({}, () => validation('remakeChargeKrw'));
    await openDialog();
    fillValid(/^고객 귀책/);
    writeCharge('30000');
    submit();

    await within(dialog()).findByText('추가 청구액을 다시 확인해주세요.');
    expect(screen.getByRole('dialog', { name: TITLE })).toBeTruthy();
    // 입력은 그대로이고 주문은 다시 받지 않는다
    expect(
      (
        within(dialog()).getByLabelText(
          '추가 청구액 (원, 공급가, 선택)',
        ) as HTMLInputElement
      ).value,
    ).toBe('30000');
    expect(countCalls(calls, `GET ${PATH}`)).toBe(1);
  });

  it('칸을 알 수 없는 400은 일반 문구로 알리고 열어 둔다', async () => {
    setup({}, () => apiError(400, 'VALIDATION_FAILED'));
    await openDialog();
    fillValid();
    submit();

    const alert = await within(dialog()).findByRole('alert');
    expect(alert.textContent).toBe('입력한 내용을 다시 확인해주세요.');
  });

  it('품목 번호가 이 주문 것이 아니라고 하면(400) 품목 칸에 알리고 최신 내용을 받는다', async () => {
    const { calls } = setup({}, () => validation('itemNos'));
    await openDialog();
    fillValid();
    fireEvent.click(itemBox(/bracket_v3\.stl/));
    submit();

    await within(dialog()).findByText(
      '이 주문의 품목이 아니에요. 최신 내용을 불러왔어요.',
    );
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));
  });

  it('이미 출고되는 등 되돌릴 수 없는 상태(409)면 닫고 안내하며 최신 내용을 받는다', async () => {
    const { calls } = setup({}, (_call, state) => {
      state.order = { ...state.order, status: 'SHIPPED' };
      return apiError(409, 'INVALID_STATUS_TRANSITION');
    });
    await openDialog();
    fillValid();
    submit();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      screen.getByText(
        '주문 상태가 바뀌어 지금은 이 처리를 할 수 없어요. 최신 내용을 불러왔어요.',
      ),
    ).toBeTruthy();
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));
    await waitFor(() => expect(remakeButton()).toBeNull());
  });

  it('권한이 없으면(403) 대화상자 안에 알리고 입력을 둔다', async () => {
    const { calls } = setup({}, () => apiError(403, 'FORBIDDEN'));
    await openDialog();
    fillValid();
    submit();

    const alert = await within(dialog()).findByRole('alert');
    expect(alert.textContent).toBe(
      '상태를 바꿀 권한이 없어요. 운영자 또는 관리자 계정이 필요해요.',
    );
    expect(countCalls(calls, `GET ${PATH}`)).toBe(1);
    expect(
      (
        within(dialog()).getByLabelText(
          '되돌림 사유 (필수)',
        ) as HTMLTextAreaElement
      ).value,
    ).toBe('  층 분리 불량  ');
  });

  it('연결이 끊기면 열어 둔 채 알리고 다시 받는다. 같은 입력은 같은 키로, 고친 입력은 새 키로 보낸다', async () => {
    let connected = false;
    const { calls } = setup({}, (call, state) => {
      if (!connected) throw new TypeError('Failed to fetch');
      return rollback(call, state);
    });
    await openDialog();
    fillValid();
    submit();

    const alert = await within(dialog()).findByRole('alert');
    expect(alert.textContent).toContain('서버에 연결할 수 없어요.');
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));

    // 같은 입력으로 다시: 같은 키
    submit();
    await within(dialog()).findByRole('alert');
    await waitFor(() => expect(posts(calls)).toHaveLength(2));
    // 귀책을 바꾸면 본문이 달라져 새 키
    fireEvent.click(radio(/^고객 귀책/));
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

  it('서버 오류(5xx) 뒤 같은 입력은 같은 키로, 청구액을 고치면 새 키로 보낸다', async () => {
    let failing = true;
    const { calls } = setup({}, (call, state) =>
      failing ? apiError(500, 'INTERNAL_ERROR') : rollback(call, state),
    );
    await openDialog();
    fillValid(/^고객 귀책/);
    writeCharge('30000');
    submit();
    await within(dialog()).findByRole('alert');

    // 5xx 뒤 같은 입력은 같은 키, 청구액을 고치면 새 키
    submit();
    await waitFor(() => expect(posts(calls)).toHaveLength(2));
    await within(dialog()).findByRole('alert');
    writeCharge('40000');
    failing = false;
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
      denied ? apiError(403, 'FORBIDDEN') : rollback(call, state),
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

  it('실패 뒤 다시 열면 이전 오류는 지워진다', async () => {
    setup({}, () => apiError(403, 'FORBIDDEN'));
    await openDialog();
    fillValid();
    submit();
    await within(dialog()).findByRole('alert');

    fireEvent.click(within(dialog()).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(remakeButton()!);
    await screen.findByRole('dialog', { name: TITLE });
    expect(within(dialog()).queryByRole('alert')).toBeNull();
  });
});
