'use client';

import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { OrderDetail } from '@/features/orders/api/order-detail-api';
import type { StatusTarget } from '../api/order-status-api';
import { useChangeOrderStatus } from '../hooks/use-change-order-status';
import {
  alreadyDone,
  copyFor,
  dialogDescriptionFor,
  transitionOffer,
} from '../utils/status-transition';

type Outcome = { text: string };

/**
 * 검토 정보 위의 "주문 처리" 카드 (F4-03, POST /orders/{orderNo}/status-events).
 * 주문 상태의 다음 한 단계만 버튼으로 보인다: 접수 → `검토 시작`, 확인 중 → `제작 대기로 전환`(결제 완료만),
 * 제작 대기 → `출력 시작`(재제작 추가 청구 미납이면 불가), 제작 중 → `제작 완료`, 제작 완료 → `출고`.
 * 조건이 안 맞으면 버튼 없이 이유를 안내하고, 출고 · 반려 · 취소 주문에는 카드가 없다. 단계 건너뛰기 버튼은 없다.
 * 주문 상세가 최신이 아닐 수 있으면(재조회 실패) 버튼을 숨긴다. 서버도 허용 전이와 결제 여부를 다시 확인한다.
 * 성공하거나 화면이 서버와 달랐다고 드러나면 onChanged로 주문 · 결제 내역 · 상태 이력을 다시 받는다.
 */
export function OpsOrderTransition({
  order,
  detailStale,
  onChanged,
}: {
  order: Pick<
    OrderDetail,
    | 'orderNo'
    | 'status'
    | 'paymentStatus'
    | 'remakeCharge'
    | 'printingStartedAt'
  >;
  /** 주문 상세를 다시 받다 실패해 order가 최신이 아닐 수 있다 */
  detailStale: boolean;
  onChanged: () => void;
}) {
  const titleId = useId();
  const [target, setTarget] = useState<StatusTarget | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // 성공한 직후에는 새 상세가 오기 전에도 같은 상태에서 다시 누르지 못하게 한다
  const [doneFrom, setDoneFrom] = useState<OrderDetail['status'] | null>(null);
  const { change, pending, failure, clearFailure } = useChangeOrderStatus(
    order.orderNo,
  );
  const offer =
    detailStale || order.status === doneFrom ? null : transitionOffer(order);

  const submit = async (to: StatusTarget) => {
    const result = await change(to);
    if (!result) return;
    if (result.ok) {
      setOutcome({
        // applied:false는 이미 그 상태(다른 운영자가 먼저 처리, DUPLICATE)
        text: result.change.applied ? copyFor(to).done : alreadyDone(to),
      });
      // 성공 응답이 온 순간의 화면 상태(order.status)가 아니라 전이의 출발 상태를 기억한다.
      // 그 사이 화면이 이미 도착 상태로 다시 받아졌어도(연결 실패 뒤 재조회, 다른 운영자가 먼저 처리) 다음 버튼이 가려지지 않는다
      setDoneFrom(copyFor(to).from);
      setTarget(null);
      onChanged();
      return;
    }
    if (result.failure.outdated) onChanged();
    if (result.failure.closeDialog) {
      setOutcome({ text: result.failure.message });
      setTarget(null);
    }
  };

  if (!offer && !outcome) return null;
  const copy = target ? copyFor(target) : null;
  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-4 rounded-card border border-border bg-card p-4"
    >
      <h2 id={titleId} className="text-title font-semibold">
        주문 처리
      </h2>
      {outcome && (
        <p
          role="status"
          className="rounded-card bg-secondary px-3 py-2.5 text-label"
        >
          {outcome.text}
        </p>
      )}
      {offer?.kind === 'ready' && (
        <div>
          <Button
            variant="primary"
            onClick={() => {
              clearFailure();
              setOutcome(null);
              setTarget(offer.copy.to);
            }}
          >
            {offer.copy.button}
          </Button>
        </div>
      )}
      {offer?.kind === 'blocked' && (
        <p className="text-label text-muted-foreground">{offer.reason}</p>
      )}
      <Dialog
        open={target !== null}
        onOpenChange={(next) => {
          if (!pending && !next) setTarget(null);
        }}
      >
        <DialogContent>
          {target && copy && (
            <ConfirmBody
              copy={copy}
              description={dialogDescriptionFor(target, order)}
              orderNo={order.orderNo}
              pending={pending}
              error={failure && !failure.closeDialog ? failure.message : null}
              onConfirm={() => void submit(target)}
            />
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function ConfirmBody({
  copy,
  description,
  orderNo,
  pending,
  error,
  onConfirm,
}: {
  copy: ReturnType<typeof copyFor>;
  description: string;
  orderNo: string;
  pending: boolean;
  error: string | null;
  onConfirm: () => void;
}) {
  return (
    <>
      <DialogHeader showCloseButton={false}>
        <DialogTitle>{copy.dialogTitle}</DialogTitle>
        <DialogDescription>
          주문 <span className="font-mono">{orderNo}</span> · {description}
        </DialogDescription>
      </DialogHeader>
      {error && (
        <DialogBody>
          <p role="alert" className="py-3 text-label text-danger">
            {error}
          </p>
        </DialogBody>
      )}
      <DialogFooter>
        <DialogClose asChild>
          <Button disabled={pending}>취소</Button>
        </DialogClose>
        <Button
          variant="primary"
          loading={pending}
          loadingText={copy.confirming}
          onClick={onConfirm}
        >
          {copy.confirm}
        </Button>
      </DialogFooter>
    </>
  );
}
