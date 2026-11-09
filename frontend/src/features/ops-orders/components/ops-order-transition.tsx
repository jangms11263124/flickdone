'use client';

import { useId, useRef, useState } from 'react';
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
import { Field } from '@/components/ui/field';
import { Textarea } from '@/components/ui/textarea';
import type { OrderDetail } from '@/features/orders/api/order-detail-api';
import { focusOutcomeOnClose } from '@/lib/focus';
import type { OpsRemake, OpsStatusChange } from '../api/order-status-api';
import { useChangeOrderStatus } from '../hooks/use-change-order-status';
import { OpsOrderRemakeDialog } from './ops-order-remake-dialog';
import { canRemake, remakeDoneText } from '../utils/remake-form';
import {
  alreadyDone,
  closingActions,
  dialogDescriptionFor,
  transitionOffer,
  type TransitionCopy,
} from '../utils/status-transition';

type Outcome = { text: string };

/**
 * 검토 정보 위의 "주문 처리" 카드 (F4-03, POST /orders/{orderNo}/status-events).
 * 다음 진행 단계와 현재 허용된 반려 · 취소 · 재제작 되돌림(제작 중 · 제작 완료)을 보여준다. 제작 대기와 출력 시작은 결제 조건도 확인한다.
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
    | 'items'
  >;
  /** 주문 상세를 다시 받다 실패해 order가 최신이 아닐 수 있다 */
  detailStale: boolean;
  onChanged: () => void;
}) {
  const titleId = useId();
  const [selected, setSelected] = useState<{
    copy: TransitionCopy;
    from: OrderDetail['status'];
  } | null>(null);
  // 재제작 대화상자를 연 순간의 주문 상태. 닫혀 있으면 null
  const [remakeFrom, setRemakeFrom] = useState<OrderDetail['status'] | null>(
    null,
  );
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const outcomeRef = useRef<HTMLParagraphElement>(null);
  // 성공한 직후에는 새 상세가 오기 전에도 같은 상태에서 다시 누르지 못하게 한다
  const [doneFrom, setDoneFrom] = useState<OrderDetail['status'] | null>(null);
  const { change, pending, failure, clearFailure } = useChangeOrderStatus(
    order.orderNo,
  );
  const hideActions = detailStale || order.status === doneFrom;
  const offer = hideActions ? null : transitionOffer(order);
  const closing = hideActions ? [] : closingActions(order);
  const remakeAvailable = !hideActions && canRemake(order);
  const copy = selected?.copy;
  const endsOrder = copy?.to === 'REJECTED' || copy?.to === 'CANCELLED';
  const canConfirm = !endsOrder || closing.some(({ to }) => to === copy.to);

  const open = (next: TransitionCopy) => {
    clearFailure();
    setOutcome(null);
    setSelected({ copy: next, from: order.status });
  };

  const submit = async (body: OpsStatusChange) => {
    if (!selected || !canConfirm) return;
    const result = await change(body);
    if (!result) return;
    if (result.ok) {
      setOutcome({
        // applied:false는 이미 그 상태(다른 운영자가 먼저 처리, DUPLICATE)
        text: result.change.applied
          ? selected.copy.done
          : alreadyDone(body.toStatus),
      });
      // 성공 응답이 온 순간의 화면 상태(order.status)가 아니라 전이의 출발 상태를 기억한다.
      // 그 사이 화면이 이미 도착 상태로 다시 받아졌어도(연결 실패 뒤 재조회, 다른 운영자가 먼저 처리) 다음 버튼이 가려지지 않는다
      setDoneFrom(selected.from);
      setSelected(null);
      onChanged();
      return;
    }
    if (result.failure.outdated) onChanged();
    if (result.failure.closeDialog) {
      setOutcome({ text: result.failure.message });
      setSelected(null);
    }
  };

  const submitRemake = async (body: OpsRemake) => {
    if (remakeFrom === null) return;
    const result = await change(body);
    if (!result) return;
    if (result.ok) {
      setOutcome({
        // applied:false는 이미 제작 대기(다른 운영자가 먼저 되돌림, DUPLICATE)
        text: result.change.applied
          ? remakeDoneText(body.fault)
          : alreadyDone('QUEUED'),
      });
      setDoneFrom(remakeFrom);
      setRemakeFrom(null);
      onChanged();
      return;
    }
    if (result.failure.outdated) onChanged();
    if (result.failure.closeDialog) {
      setOutcome({ text: result.failure.message });
      setRemakeFrom(null);
    }
  };

  if (
    !offer &&
    !closing.length &&
    !remakeAvailable &&
    !outcome &&
    !selected &&
    remakeFrom === null
  ) {
    return null;
  }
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
          ref={outcomeRef}
          tabIndex={-1}
          role="status"
          className="rounded-card bg-secondary px-3 py-2.5 text-label"
        >
          {outcome.text}
        </p>
      )}
      {offer?.kind === 'blocked' && (
        <p className="text-label text-muted-foreground">{offer.reason}</p>
      )}
      {(offer?.kind === 'ready' || closing.length > 0 || remakeAvailable) && (
        <div className="flex flex-wrap gap-2">
          {offer?.kind === 'ready' && (
            <Button variant="primary" onClick={() => open(offer.copy)}>
              {offer.copy.button}
            </Button>
          )}
          {remakeAvailable && (
            <Button
              onClick={() => {
                clearFailure();
                setOutcome(null);
                setRemakeFrom(order.status);
              }}
            >
              재제작으로 되돌리기
            </Button>
          )}
          {closing.map((action) => (
            <Button
              key={action.to}
              variant="quiet"
              onClick={() => open(action)}
            >
              {action.button}
            </Button>
          ))}
        </div>
      )}
      <OpsOrderRemakeDialog
        open={remakeFrom !== null}
        order={order}
        pending={pending}
        failure={failure}
        onOpenChange={(next) => {
          if (!next) setRemakeFrom(null);
        }}
        onCloseAutoFocus={(event) =>
          focusOutcomeOnClose(event, outcomeRef.current)
        }
        onSubmit={(body) => void submitRemake(body)}
      />
      <Dialog
        open={selected !== null}
        onOpenChange={(next) => {
          if (!pending && !next) setSelected(null);
        }}
      >
        <DialogContent
          onCloseAutoFocus={(event) =>
            focusOutcomeOnClose(event, outcomeRef.current)
          }
        >
          {copy && (
            <ConfirmBody
              copy={copy}
              description={dialogDescriptionFor(copy.to, order)}
              orderNo={order.orderNo}
              endsOrder={endsOrder}
              refundPending={endsOrder && order.paymentStatus === 'PAID'}
              canConfirm={canConfirm}
              pending={pending}
              error={failure?.closeDialog ? null : (failure?.message ?? null)}
              onConfirm={(body) => void submit(body)}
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
  endsOrder,
  refundPending,
  canConfirm,
  pending,
  error,
  onConfirm,
}: {
  copy: TransitionCopy;
  description: string;
  orderNo: string;
  endsOrder: boolean;
  refundPending: boolean;
  canConfirm: boolean;
  pending: boolean;
  error: string | null;
  onConfirm: (body: OpsStatusChange) => void;
}) {
  const [reason, setReason] = useState('');
  const { to } = copy;
  const trimmedReason = reason.trim();
  const message = canConfirm
    ? error
    : '최신 주문 정보에서 이 처리를 할 수 있는지 확인해주세요.';

  return (
    <>
      <DialogHeader showCloseButton={false}>
        <DialogTitle>{copy.dialogTitle}</DialogTitle>
        <DialogDescription>
          주문 <span className="font-mono">{orderNo}</span> · {description}
          {refundPending && ' 처리 후 결제 상태가 환불 대기로 바뀌어요.'}
        </DialogDescription>
      </DialogHeader>
      {(to === 'REJECTED' || message) && (
        <DialogBody className="grid gap-3">
          {to === 'REJECTED' && (
            <Field
              label="고객에게 보낼 반려 사유 (필수)"
              description="반려 메일과 주문 이력에 그대로 보여요."
            >
              <Textarea
                required
                disabled={pending || !canConfirm}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </Field>
          )}
          {message && (
            <p role="alert" className="text-label text-danger">
              {message}
            </p>
          )}
        </DialogBody>
      )}
      <DialogFooter>
        <DialogClose asChild>
          <Button disabled={pending}>{endsOrder ? '돌아가기' : '취소'}</Button>
        </DialogClose>
        <Button
          variant={endsOrder ? 'danger' : 'primary'}
          disabled={!canConfirm || (to === 'REJECTED' && !trimmedReason)}
          loading={pending}
          loadingText={copy.confirming}
          onClick={() =>
            onConfirm(
              to === 'REJECTED'
                ? { toStatus: to, reason: trimmedReason }
                : { toStatus: to },
            )
          }
        >
          {copy.confirm}
        </Button>
      </DialogFooter>
    </>
  );
}
