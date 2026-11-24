// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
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
  moneyDialog,
  paymentCard,
  resetBetweenTests,
  waitForDialogClosed,
} from './ops-order-detail.fixtures';

const navigation = vi.hoisted(() => ({ orderNo: 'ORD-261020-0003' }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ orderNo: navigation.orderNo }),
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

const CONFIRM = `POST ${PATH}/payments/confirm`;
const CHARGE = 1_821_160;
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
  const calls = detailBackend(
    { order: () => state.order, payments: () => state.payments },
    { [CONFIRM]: (call) => confirm(call, state) },
  );
  return { calls, state };
}

resetBetweenTests(navigation);

const money = moneyDialog({
  trigger: '입금 확인',
  title: '입금을 확인할까요?',
  submit: '입금 확인하기',
  route: CONFIRM,
  labels: { amount: '입금액 (원)', method: '결제 수단', at: '입금 시각' },
  valid: { amount: String(CHARGE), at: '2026-10-21T11:10' },
  loadedText: '결제 내역이 아직 없어요',
  arrange: setup,
  ok: succeed,
});
const { triggerIn, dialog, field, posts, loaded, openDialog, fill, submit } =
  money;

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
    // 다음 조회부터 주문 상세만 실패
    await expectHiddenWhenDetailStale(triggerIn, {
      order: () => state.order,
      payments: () => [],
    });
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
    expect(field('입금액 (원)').value).toBe('');
    expect(field('결제 수단').value).toBe('계좌이체');
    expect(field('입금 시각').value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(field('메모 (선택)').value).toBe('');
    // 입금액이 첫 입력이라 바로 적을 수 있다
    expect(document.activeElement).toBe(field('입금액 (원)'));
  });

  it('입력이 틀리면 요청 없이 칸마다 알려 주고 첫 오류 칸으로 포커스를 옮긴다', async () => {
    const { calls } = setup();
    await openDialog();
    money.expectRejectedLocally(
      calls,
      [
        ['입금액 (원)', '0'],
        ['결제 수단', '   '],
        ['입금 시각', ''],
      ],
      [
        '입금액은 0보다 커야 해요.',
        '결제 수단을 입력해주세요.',
        '입금 시각을 입력해주세요.',
      ],
    );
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
    await money.expectCancelResets();
  });
});

describe('10 입금 확인 성공', () => {
  it('ORDER 목적 본문과 Idempotency-Key로 보내고, 닫은 뒤 주문 · 결제 · 이력을 다시 받는다', async () => {
    const { calls } = setup();
    await openDialog();

    money.fillValid({ amount: '1,821,160', method: '  계좌이체  ' });
    fill('메모 (선택)', '  입금자명 확인  ');
    submit();

    await money.expectRecorded(calls, {
      body: {
        amountKrw: CHARGE,
        method: '계좌이체',
        paidAt: '2026-10-21T02:10:00.000Z',
        purpose: 'ORDER',
        memo: '입금자명 확인',
      },
      successText: '1,821,160원 입금을 확인했어요.',
      newRow: '주문 대금 결제',
    });
  });

  it('자동 제작 대기가 켜져 응답의 주문 상태가 QUEUED면 알림에 그 사실을 덧붙이고, 다시 받은 상세의 제작 대기 상태와 다음 처리 버튼을 보인다', async () => {
    const { calls } = setup({}, (_call, state) => {
      // 서버가 입금 확인과 같은 요청에서 RECEIVED → REVIEWING → QUEUED까지 넘겼다
      state.order = { ...state.order, paymentStatus: 'PAID', status: 'QUEUED' };
      state.payments = [orderPayment()];
      return json(201, { ...confirmed, status: 'QUEUED' });
    });
    await money.openAndSubmitValid();

    await waitForDialogClosed();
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
    await money.openAndSubmitValid();

    await waitForDialogClosed();
    expect(screen.getByText('1,821,160원 입금을 확인했어요.')).toBeTruthy();
    expect(document.body.textContent).not.toContain(
      '자동 제작 대기 설정에 따라',
    );
  });

  it('메모를 비우면 메모 없이 보낸다', () => money.expectSentWithoutMemo());

  it('요청 중에는 버튼이 잠기고 중복 요청 · 닫기가 막힌다', () =>
    money.expectLockedWhilePending('확인하는 중', true));
});

describe('10 입금 확인 실패', () => {
  it('청구 금액과 다른 입금액도 그대로 보내고, 서버가 다르다고 하면(400) 입금액 칸에 알린 뒤 열어 둔다. 다음 시도는 새 키로 보낸다', async () => {
    const { calls } = setup({}, (call, state) =>
      (call.body as { amountKrw: number }).amountKrw === CHARGE
        ? succeed(call, state)
        : apiError(400, 'PAYMENT_AMOUNT_MISMATCH'),
    );
    await money.expectMismatchThenNewKey(calls, {
      wrong: '1821159',
      sentBody: { amountKrw: 1_821_159 },
      message:
        '입금액이 이 주문의 청구 금액(부가세 포함)과 달라요. 입금 내역을 다시 확인해주세요.',
      right: String(CHARGE),
    });
  });

  it('이미 확인된 주문(409)이면 닫고 안내하며 최신 내용을 받는다', async () => {
    const { calls } = setup({}, (_call, state) => {
      // 다른 운영자가 먼저 확인했다
      state.order = { ...state.order, paymentStatus: 'PAID' };
      state.payments = [orderPayment()];
      return apiError(409, 'PAYMENT_ALREADY_CONFIRMED');
    });
    await money.openAndSubmitValid();

    await expectClosedWithNotice(calls, {
      message: '이미 입금이 확인된 주문이에요. 최신 내용을 불러왔어요.',
      trigger: triggerIn,
      newRow: '주문 대금 결제',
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

  it('연결이 끊기면 열어 둔 채 알리고 처리 여부를 보려고 다시 받는다. 같은 입력은 같은 키로, 고친 입력은 새 키로 보낸다', () =>
    money.expectNetworkRetryKeys(() => fill('결제 수단', '무통장입금')));

  it('서버 오류(5xx)는 같은 키로 다시 보낸다', () =>
    money.expectServerErrorSameKey(
      '입금을 확인하지 못했어요. 잠시 후 다시 시도해주세요.',
    ));

  it('실패 뒤 다시 열면 이전 오류는 지워진다', () =>
    money.expectReopenClearsAlert());
});
