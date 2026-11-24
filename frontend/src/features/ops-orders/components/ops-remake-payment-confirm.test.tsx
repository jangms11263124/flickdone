// @vitest-environment jsdom
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import OpsOrderDetailPage from '@/app/backoffice/(console)/ops/orders/[orderNo]/page';
import type {
  OrderDetail,
  OrderPayment,
} from '@/features/orders/api/order-detail-api';
import { orderDetail, orderPayment } from '@/features/orders/utils/test-order';
import {
  apiError,
  countCalls,
  json,
  type BackendCall,
} from '@/lib/api/test-backend';
import {
  ORDER_NO,
  PATH,
  customer,
  detailBackend,
  expectClosedWithNotice,
  expectHiddenWhenDetailStale,
  idempotencyKeys,
  moneyDialog,
  paymentCard,
  resetBetweenTests,
  returnToTab,
  settle,
  waitForDialogClosed,
} from './ops-order-detail.fixtures';

const navigation = vi.hoisted(() => ({ orderNo: 'ORD-261020-0003' }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ orderNo: navigation.orderNo }),
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

const CONFIRM = `POST ${PATH}/payments/confirm`;
/** 공급가 30,000 + 부가세 3,000 */
const UNPAID = 33_000;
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
  const calls = detailBackend(
    { order: () => state.order, payments: () => state.payments },
    { [CONFIRM]: (call) => confirm(call, state) },
  );
  return { calls, state };
}

resetBetweenTests(navigation);

const DIALOG = '추가 청구 입금을 확인할까요?';
const money = moneyDialog({
  trigger: '추가 청구 입금 확인',
  title: DIALOG,
  submit: '입금 확인하기',
  route: CONFIRM,
  labels: { amount: '입금액 (원)', method: '결제 수단', at: '입금 시각' },
  valid: { amount: String(UNPAID), at: '2026-10-21T11:10' },
  loadedText: '주문 대금 결제',
  arrange: setup,
  ok: succeed,
});
const { triggerIn, dialog, field, posts, loaded, openDialog, fill, submit } =
  money;
const orderTrigger = () =>
  within(paymentCard()).getByRole('button', { name: '입금 확인' });
const orderTriggerIn = () =>
  within(paymentCard()).queryByRole('button', { name: '입금 확인' });
const printButton = () => screen.queryByRole('button', { name: '출력 시작' });
const BLOCKED = '재제작 추가 청구의 입금이 확인된 뒤 출력할 수 있어요.';

describe('72 추가 청구 입금 확인 버튼', () => {
  it('미납 재제작 추가 청구가 있으면 결제 카드에 보이고, 주문 대금 입금 확인은 없다', async () => {
    setup();
    await loaded();
    expect(triggerIn()).not.toBeNull();
    expect(orderTriggerIn()).toBeNull();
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
    // 다음 조회부터 주문 상세만 실패
    await expectHiddenWhenDetailStale(triggerIn, {
      order: () => state.order,
      payments: () => state.payments,
    });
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
    expect(field('입금액 (원)').value).toBe('');
    expect(field('결제 수단').value).toBe('계좌이체');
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
    money.expectRejectedLocally(
      calls,
      [
        ['입금액 (원)', '삼만원'],
        ['결제 수단', '   '],
      ],
      ['입금액은 숫자만 입력해주세요.', '결제 수단을 입력해주세요.'],
    );
  });

  it('취소하면 닫히고, 다시 열면 입력이 비워진다', async () => {
    setup();
    await openDialog();
    await money.expectCancelResets();
  });
});

describe('72 추가 청구 입금 확인 성공', () => {
  it('REMAKE 목적 본문과 Idempotency-Key로 보내고, 닫은 뒤 주문 · 결제 · 이력을 다시 받는다', async () => {
    const { calls } = setup();
    await openDialog();

    money.fillValid({ amount: '33,000' });
    fill('메모 (선택)', '  입금자명 확인  ');
    submit();

    await money.expectRecorded(calls, {
      body: {
        amountKrw: UNPAID,
        method: '계좌이체',
        paidAt: '2026-10-21T02:10:00.000Z',
        purpose: 'REMAKE',
        memo: '입금자명 확인',
      },
      successText: '33,000원 추가 청구 입금을 확인했어요.',
      newRow: '재제작 추가 결제',
    });
  });

  it('입금이 확인되면 출력 시작 안내가 풀려 출력 시작 버튼이 나온다', async () => {
    setup();
    await money.openAndSubmitValid();

    await waitForDialogClosed();
    await waitFor(() => expect(printButton()).not.toBeNull());
    expect(screen.queryByText(BLOCKED)).toBeNull();
  });

  it('요청 중에는 버튼이 잠기고 중복 요청 · 닫기가 막힌다', () =>
    money.expectLockedWhilePending('확인하는 중', false));
});

describe('72 추가 청구 입금 확인 실패', () => {
  it('미납액과 다른 입금액도 그대로 보내고, 서버가 다르다고 하면(400) 입금액 칸에 알린 뒤 열어 둔다. 다음 시도는 새 키로 보낸다', async () => {
    const { calls } = setup({}, (call, state) =>
      (call.body as { amountKrw: number }).amountKrw === UNPAID
        ? succeed(call, state)
        : apiError(400, 'PAYMENT_AMOUNT_MISMATCH'),
    );
    await money.expectMismatchThenNewKey(calls, {
      wrong: '30000',
      sentBody: { amountKrw: 30_000, purpose: 'REMAKE' },
      message:
        '입금액이 미납 추가 청구(부가세 포함)와 달라요. 입금 내역을 다시 확인해주세요.',
      right: String(UNPAID),
    });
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
    await money.openAndSubmitValid();

    await expectClosedWithNotice(calls, {
      message:
        '미납 추가 청구가 없어요. 이미 입금이 확인됐을 수 있어요. 최신 내용을 불러왔어요.',
      trigger: triggerIn,
      newRow: '재제작 추가 결제',
    });
  });

  it('취소 · 반려된 주문(409)이면 닫고 안내하며 최신 내용을 받는다', () =>
    money.expectClosedWhenCancelled(
      '취소되거나 반려된 주문이라 입금을 확인할 수 없어요. 최신 내용을 불러왔어요.',
    ));

  it('권한이 없으면(403) 대화상자 안에 알리고 주문은 다시 받지 않는다', () =>
    money.expectForbiddenAlert(
      '입금을 확인할 권한이 없어요. 운영자 또는 관리자 계정이 필요해요.',
    ));

  it('연결이 끊기면 열어 둔 채 알리고 다시 받는다. 같은 입력은 같은 키로, 고친 입력은 새 키로 보낸다', () =>
    money.expectNetworkRetryKeys(() => fill('결제 수단', '무통장입금')));

  it('서버 오류(5xx)는 같은 키로 다시 보낸다', () =>
    money.expectServerErrorSameKey());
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

    fireEvent.click(orderTrigger());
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
    await money.openAndSubmitValid();
    await waitForDialogClosed();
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

    fireEvent.click(money.trigger());
    await screen.findByRole('dialog', { name: DIALOG });
    expect(dialog().textContent).toContain(
      '미납 추가 청구(부가세 포함) 44,000원과 같아야 해요.',
    );
    money.fillValid({ amount: '44000' });
    submit();

    await waitForDialogClosed();
    const sent = posts(calls);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.body).toMatchObject({
      amountKrw: 44_000,
      purpose: 'REMAKE',
    });
    const [firstKey, secondKey] = idempotencyKeys(sent);
    expect(secondKey).not.toBe(firstKey);
    await waitFor(() => expect(triggerIn()).toBeNull());
  });

  it('성공했어도 다시 받은 상세가 아직 이전 상태이면 버튼은 숨겨 둔다(중복 확인 방지)', async () => {
    // 응답은 성공이지만 조회에는 아직 반영되지 않은 상태
    const { calls } = setup({}, () => json(201, confirmed));
    await money.openAndSubmitValid();

    await waitForDialogClosed();
    await waitFor(() => expect(countCalls(calls, `GET ${PATH}`)).toBe(2));
    await settle();
    expect(
      screen.getByText('33,000원 추가 청구 입금을 확인했어요.'),
    ).toBeTruthy();
    expect(triggerIn()).toBeNull();
  });
});
