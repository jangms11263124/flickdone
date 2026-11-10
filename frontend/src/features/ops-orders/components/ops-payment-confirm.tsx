'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type {
  OrderDetail,
  OrderPayment,
} from '@/features/orders/api/order-detail-api';
import { shouldAskPayment } from '@/features/orders/utils/order-detail';
import { focusOutcomeOnClose } from '@/lib/focus';
import { formatMoney } from '@/lib/format';
import type { AsyncResource } from '@/shared/hooks/use-async-resource';
import { useConfirmOrderPayment } from '../hooks/use-confirm-order-payment';
import type { PaymentPurpose } from '../utils/payment-confirm-form';
import {
  shouldAskRemakePayment,
  unpaidRemakeKrw,
} from '../utils/remake-payment';
import { OpsPaymentConfirmDialog } from './ops-payment-confirm-dialog';

type Outcome = { tone: 'success' | 'info'; text: string };

type Order = Pick<
  OrderDetail,
  'orderNo' | 'status' | 'paymentStatus' | 'chargeAmount' | 'remakeCharge'
>;

/**
 * 입금 확인을 보낸 시점의 주문 상태. 결제 상태와 재제작 청구 누계 · 입금액이 서버 값 그대로 들어 있어서,
 * 입금이 반영되거나 새 재제작 청구가 생기면 값이 달라진다.
 */
const confirmStateKey = (order: Order) => {
  const { totalKrw, vatKrw, paidKrw } = order.remakeCharge;
  return `${order.paymentStatus}|${totalKrw}|${vatKrw}|${paidKrw}`;
};

/**
 * 결제 카드의 입금 확인 (F3-04, POST /orders/{orderNo}/payments/confirm). purpose로 두 가지를 확인한다.
 * - ORDER(주문 대금, 기본): 결제 전(UNPAID)이고 취소 · 반려되지 않았고, 주문 상세가 최신이며,
 *   결제 내역에 성공한 주문 대금 기록이 없을 때만 버튼이 보인다(고객 화면의 결제 안내와 같은 판단, shouldAskPayment).
 * - REMAKE(재제작 추가 청구): 미납 추가 청구가 있고(remakeCharge.pending) 취소 · 반려되지 않았고 주문 상세가 최신일 때
 *   버튼이 보인다(shouldAskRemakePayment). 입금액은 미납 추가 청구(부가세 포함)와 같아야 하고, 확인되면 다시 출력할 수 있다.
 * 서버도 같은 조건을 다시 확인한다. 성공하거나 화면이 서버와 달랐다고 드러나면 onChanged로 주문 · 결제 내역 · 상태 이력을 다시 받는다.
 */
export function OpsPaymentConfirm({
  order,
  payments,
  detailStale,
  onChanged,
  purpose = 'ORDER',
}: {
  order: Order;
  payments: AsyncResource<OrderPayment[]>;
  /** 주문 상세를 다시 받다 실패해 order가 최신이 아닐 수 있다 */
  detailStale: boolean;
  onChanged: () => void;
  purpose?: PaymentPurpose;
}) {
  const remake = purpose === 'REMAKE';
  const [open, setOpen] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // 확인에 성공하면 연 버튼이 사라지므로, 대화상자가 닫힐 때 포커스를 이 결과 안내로 옮긴다 (ui-rules 10.2)
  const outcomeRef = useRef<HTMLParagraphElement>(null);
  // 성공한 확인을 보낸 시점의 주문 상태. 지금 상세가 아직 그 상태이면 새 상세가 오지 않은 것이다
  const [confirmedFrom, setConfirmedFrom] = useState<string | null>(null);
  const { confirm, pending, failure, clearFailure } = useConfirmOrderPayment(
    order.orderNo,
  );
  // 성공한 직후에는 새 상세가 오기 전에도 다시 누르지 못하게 한다. 상세가 바뀌면(새 재제작 청구 포함) 다시 누를 수 있다
  const canConfirm =
    confirmedFrom !== confirmStateKey(order) &&
    (remake
      ? shouldAskRemakePayment(order, detailStale)
      : shouldAskPayment(order, payments, detailStale));

  const submit = async (body: Parameters<typeof confirm>[0]) => {
    const sentFrom = confirmStateKey(order);
    const result = await confirm(body);
    if (!result) return;
    if (result.ok) {
      setConfirmedFrom(sentFrom);
      // 응답의 주문 상태는 화면 상태로 쓰지 않는다(상태는 다시 받아 서버 값을 보인다). 알림 문장에만 쓴다.
      // 주문 대금 입금 확인의 응답이 QUEUED면 ORDER.auto_queue_on_paid가 켜져 시스템이 같은 요청에서 넘긴 것이다(S15P31D110-89).
      // 재제작 추가 청구 입금은 이미 QUEUED인 주문에도 하므로 이 문장은 아래에서 주문 대금 알림에만 붙인다
      const autoQueued = result.payment.status === 'QUEUED';
      setOutcome({
        tone: 'success',
        text: remake
          ? `${formatMoney(result.payment.amountKrw)} 추가 청구 입금을 확인했어요.`
          : `${formatMoney(result.payment.amountKrw)} 입금을 확인했어요.${
              autoQueued
                ? ' 자동 제작 대기 설정에 따라 제작 대기로 넘어갔어요.'
                : ''
            }`,
      });
      setOpen(false);
      onChanged();
      return;
    }
    if (result.failure.outdated) onChanged();
    if (result.failure.closeDialog) {
      setOutcome({ tone: 'info', text: result.failure.message });
      setOpen(false);
    }
  };

  return (
    <>
      {outcome && (
        <p
          ref={outcomeRef}
          tabIndex={-1}
          role="status"
          className="rounded-card bg-secondary px-3 py-2.5 text-label"
        >
          {outcome.text}
        </p>
      )}
      {canConfirm && (
        <div>
          <Button
            onClick={() => {
              clearFailure();
              setOutcome(null);
              setConfirmedFrom(null);
              setOpen(true);
            }}
          >
            {remake ? '추가 청구 입금 확인' : '입금 확인'}
          </Button>
        </div>
      )}
      <OpsPaymentConfirmDialog
        open={open}
        orderNo={order.orderNo}
        purpose={purpose}
        expectedAmount={remake ? unpaidRemakeKrw(order) : order.chargeAmount}
        pending={pending}
        failure={failure}
        onOpenChange={setOpen}
        onCloseAutoFocus={(event) =>
          focusOutcomeOnClose(event, outcomeRef.current)
        }
        onSubmit={(body) => void submit(body)}
      />
    </>
  );
}
