// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import OpsOrderDetailPage from '@/app/backoffice/(console)/ops/orders/[orderNo]/page';
import type {
  OrderDetail,
  OrderPayment,
} from '@/features/orders/api/order-detail-api';
import { orderDetail, orderPayment } from '@/features/orders/utils/test-order';
import { apiError, json, type BackendCall } from '@/lib/api/test-backend';
import {
  ORDER_NO,
  PATH,
  customer,
  detailBackend,
  expectClosedWithNotice,
  expectHiddenWhenDetailStale,
  moneyDialog,
  paymentCard,
  resetBetweenTests,
} from './ops-order-detail.fixtures';

const navigation = vi.hoisted(() => ({ orderNo: 'ORD-261020-0003' }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ orderNo: navigation.orderNo }),
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

const REFUND = `POST ${PATH}/payments/refund-complete`;
const PAID = 1_821_160;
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
  const calls = detailBackend(
    { order: () => state.order, payments: () => state.payments },
    { [REFUND]: (call) => complete(call, state) },
  );
  return { calls, state };
}

resetBetweenTests(navigation);

const money = moneyDialog({
  trigger: '환불 완료 기록',
  title: '환불 완료를 기록할까요?',
  submit: '환불 완료 기록하기',
  route: REFUND,
  labels: { amount: '환불액 (원)', method: '환불 수단', at: '환불 시각' },
  valid: { amount: String(PAID), at: '2026-10-23T11:30' },
  loadedText: '주문 대금 결제',
  arrange: setup,
  ok: succeed,
});
const { triggerIn, dialog, field, posts, loaded, openDialog, fill, submit } =
  money;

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
    // 다음 조회부터 주문 상세만 실패
    await expectHiddenWhenDetailStale(triggerIn, {
      order: () => state.order,
      payments: () => state.payments,
    });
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
    expect(field('환불액 (원)').value).toBe('');
    expect(field('환불 수단').value).toBe('계좌이체');
    expect(field('환불 시각').value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(field('메모 (선택)').value).toBe('');
    // 환불액이 첫 입력이라 바로 적을 수 있다
    expect(document.activeElement).toBe(field('환불액 (원)'));
  });

  it('결제 내역에서 결제 금액을 하나로 정할 수 없으면 금액 없이 안내한다', async () => {
    setup({}, succeed, [orderPayment(), orderPayment({ amountKrw: 1000 })]);
    render(<OpsOrderDetailPage />);
    await screen.findAllByText('주문 대금 결제');
    fireEvent.click(money.trigger());
    await screen.findByRole('dialog');
    expect(dialog().textContent).toContain(
      '결제한 금액(부가세 포함) 전액과 같아야 해요.',
    );
    expect(dialog().textContent).not.toContain('1,821,160원');
  });

  it('입력이 틀리면 요청 없이 칸마다 알려 주고 첫 오류 칸으로 포커스를 옮긴다', async () => {
    const { calls } = setup();
    await openDialog();
    money.expectRejectedLocally(
      calls,
      [
        ['환불액 (원)', '0'],
        ['환불 수단', '   '],
        ['환불 시각', ''],
      ],
      [
        '환불액은 0보다 커야 해요.',
        '환불 수단을 입력해주세요.',
        '환불 시각을 입력해주세요.',
      ],
    );
  });

  it('취소하면 닫히고, 다시 열면 입력이 비워진다', async () => {
    setup();
    await openDialog();
    await money.expectCancelResets();
  });
});

describe('10 환불 완료 기록 성공', () => {
  it('본문과 Idempotency-Key로 보내고, 닫은 뒤 주문 · 결제 · 이력을 다시 받아 환불 내역을 보인다', async () => {
    const { calls } = setup();
    await openDialog();

    money.fillValid({ amount: '1,821,160', method: '  계좌이체  ' });
    fill('메모 (선택)', '  외부 환불 확인  ');
    submit();

    await money.expectRecorded(calls, {
      body: {
        amountKrw: PAID,
        method: '계좌이체',
        refundedAt: '2026-10-23T02:30:00.000Z',
        memo: '외부 환불 확인',
      },
      successText: '1,821,160원 환불 완료를 기록했어요.',
      newRow: '주문 대금 환불',
    });
    // 입금 확인 전용 값이 섞이지 않고, 대기 안내는 더 이상 없다
    expect(posts(calls)[0]?.body).not.toHaveProperty('purpose');
    expect(paymentCard().textContent).not.toContain('환불 대기 중이에요.');
  });

  it('메모를 비우면 메모 없이 보낸다', () => money.expectSentWithoutMemo());

  it('요청 중에는 버튼이 잠기고 중복 요청 · 닫기가 막힌다', () =>
    money.expectLockedWhilePending('기록하는 중', true));
});

describe('10 환불 완료 기록 실패', () => {
  it('결제 금액과 다른 환불액도 그대로 보내고, 서버가 다르다고 하면(400) 환불액 칸에 알린 뒤 열어 둔다. 다음 시도는 새 키로 보낸다', async () => {
    const { calls } = setup({}, (call, state) =>
      (call.body as { amountKrw: number }).amountKrw === PAID
        ? succeed(call, state)
        : apiError(400, 'PAYMENT_AMOUNT_MISMATCH'),
    );
    await money.expectMismatchThenNewKey(calls, {
      wrong: '1000000',
      sentBody: { amountKrw: 1_000_000 },
      message:
        '환불액이 이 주문의 결제 금액(부가세 포함)과 달라요. 전액 환불한 내역을 다시 확인해주세요.',
      right: String(PAID),
    });
  });

  it('이미 환불 완료로 기록된 주문(409)이면 닫고 안내하며 최신 내용을 받는다', async () => {
    const { calls } = setup({}, (_call, state) => {
      // 다른 운영자가 먼저 기록했다
      state.order = { ...state.order, paymentStatus: 'REFUNDED' };
      state.payments = [refundRow(), ...state.payments];
      return apiError(409, 'REFUND_NOT_PENDING');
    });
    await money.openAndSubmitValid();

    await expectClosedWithNotice(calls, {
      message:
        '환불 대기 상태가 아니에요. 이미 환불 완료로 기록됐을 수 있어요. 최신 내용을 불러왔어요.',
      trigger: triggerIn,
      newRow: '주문 대금 환불',
    });
  });

  it('권한이 없으면(403) 대화상자 안에 알리고 주문은 다시 받지 않는다', () =>
    money.expectForbiddenAlert(
      '환불 완료를 기록할 권한이 없어요. 운영자 또는 관리자 계정이 필요해요.',
    ));

  it('서버가 실제 결제액을 확인하지 못하면(500) 일반 문구로 알리고 입력을 둔다', async () => {
    setup({}, () => apiError(500, 'INTERNAL_ERROR'));
    await money.openAndSubmitValid();

    const alert = await within(dialog()).findByRole('alert');
    expect(alert.textContent).toBe(
      '환불 완료를 기록하지 못했어요. 잠시 후 다시 시도해주세요.',
    );
    expect(field('환불액 (원)').value).toBe(String(PAID));
  });

  it('연결이 끊기면 열어 둔 채 알리고 처리 여부를 보려고 다시 받는다. 같은 입력은 같은 키로, 고친 입력은 새 키로 보낸다', () =>
    money.expectNetworkRetryKeys(() => fill('환불 수단', '무통장 환불')));

  it('서버가 분명히 거절한 뒤 같은 입력을 다시 보내면 새 키로 보낸다', () =>
    money.expectDeniedNewKey());

  it('서버 오류(5xx)는 같은 키로 다시 보낸다', () =>
    money.expectServerErrorSameKey());

  it('실패 뒤 다시 열면 이전 오류는 지워진다', () =>
    money.expectReopenClearsAlert());
});
