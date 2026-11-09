'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type {
  OrderDetail,
  OrderPayment,
} from '@/features/orders/api/order-detail-api';
import { shouldAskPayment } from '@/features/orders/utils/order-detail';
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
  order: Pick<
    OrderDetail,
    'orderNo' | 'status' | 'paymentStatus' | 'chargeAmount' | 'remakeCharge'
  >;
  payments: AsyncResource<OrderPayment[]>;
  /** 주문 상세를 다시 받다 실패해 order가 최신이 아닐 수 있다 */
  detailStale: boolean;
  onChanged: () => void;
  purpose?: PaymentPurpose;
}) {
  const remake = purpose === 'REMAKE';
  const [open, setOpen] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const { confirm, pending, failure, clearFailure } = useConfirmOrderPayment(
    order.orderNo,
  );
  // 성공한 직후에는 새 상세가 오기 전에도 다시 누르지 못하게 한다
  const canConfirm =
    outcome?.tone !== 'success' &&
    (remake
      ? shouldAskRemakePayment(order, detailStale)
      : shouldAskPayment(order, payments, detailStale));

  const submit = async (body: Parameters<typeof confirm>[0]) => {
    const result = await confirm(body);
    if (!result) return;
    if (result.ok) {
      setOutcome({
        tone: 'success',
        text: remake
          ? `${formatMoney(result.payment.amountKrw)} 추가 청구 입금을 확인했어요.`
          : `${formatMoney(result.payment.amountKrw)} 입금을 확인했어요.`,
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
        onSubmit={(body) => void submit(body)}
      />
    </>
  );
}
