'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type {
  OrderDetail,
  OrderPayment,
} from '@/features/orders/api/order-detail-api';
import { focusOutcomeOnClose } from '@/lib/focus';
import { formatMoney } from '@/lib/format';
import type { AsyncResource } from '@/shared/hooks/use-async-resource';
import { useCompleteOrderRefund } from '../hooks/use-complete-order-refund';
import {
  paidOrderAmount,
  shouldRecordRefund,
} from '../utils/refund-complete-state';
import { OpsRefundCompleteDialog } from './ops-refund-complete-dialog';

type Outcome = { tone: 'success' | 'info'; text: string };

/**
 * 결제 카드의 환불 완료 기록 (F4-03, POST /orders/{orderNo}/payments/refund-complete).
 * 환불 대기 주문(취소 · 반려 때 결제됐던 주문)에서 운영자가 외부 환불을 마친 뒤 금액 · 수단 · 시각을 기록한다. 환불 자체는 하지 않는다.
 * 버튼은 환불 대기이고 주문 상세가 최신이며 결제 내역에 환불 기록이 없을 때만 보인다(shouldRecordRefund). 서버도 다시 확인한다.
 * 성공하거나 화면이 서버와 달랐다고 드러나면 onChanged로 주문 · 결제 내역 · 상태 이력을 다시 받는다.
 */
export function OpsRefundComplete({
  order,
  payments,
  detailStale,
  onChanged,
}: {
  order: Pick<OrderDetail, 'orderNo' | 'paymentStatus'>;
  payments: AsyncResource<OrderPayment[]>;
  /** 주문 상세를 다시 받다 실패해 order가 최신이 아닐 수 있다 */
  detailStale: boolean;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // 기록에 성공하면 연 버튼이 사라지므로, 대화상자가 닫힐 때 포커스를 이 결과 안내로 옮긴다 (ui-rules 10.2)
  const outcomeRef = useRef<HTMLParagraphElement>(null);
  const { complete, pending, failure, clearFailure } = useCompleteOrderRefund(
    order.orderNo,
  );
  // 성공한 직후에는 새 상세가 오기 전에도 다시 누르지 못하게 한다
  const canRecord =
    outcome?.tone !== 'success' &&
    shouldRecordRefund(order, payments, detailStale);

  const submit = async (body: Parameters<typeof complete>[0]) => {
    const result = await complete(body);
    if (!result) return;
    if (result.ok) {
      setOutcome({
        tone: 'success',
        text: `${formatMoney(result.refund.amountKrw)} 환불 완료를 기록했어요.`,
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
      {canRecord && (
        <div className="grid justify-items-start gap-3">
          <p className="text-label text-muted-foreground">
            환불 대기 중이에요. 고객에게 결제 금액 전액을 환불한 뒤 완료를
            기록해주세요.
          </p>
          <Button
            onClick={() => {
              clearFailure();
              setOutcome(null);
              setOpen(true);
            }}
          >
            환불 완료 기록
          </Button>
        </div>
      )}
      <OpsRefundCompleteDialog
        open={open}
        orderNo={order.orderNo}
        paidAmount={paidOrderAmount(payments)}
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
