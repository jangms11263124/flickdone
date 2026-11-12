'use client';

import { useRef, useState } from 'react';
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
  DialogTrigger,
} from '@/components/ui/dialog';
import { Sentences } from '@/components/ui/sentences';
import { createIdempotencyKey, isApiError } from '@/lib/api';
import { cancelOrder, type OrderDetail } from '../api/order-detail-api';

type CancelFailure = {
  message: string;
  blocked: boolean;
  refresh: boolean;
};

const STATUS_CHANGED = '주문 상태가 바뀌어 취소할 수 없어요.';
// 출력 대기(아직 출력 전)는 취소할 수 있는 때를 긍정형으로, 진행 상황 단계 이름('파일 확인 중')과 같은 말로 알린다.
// 한 번 출력한 주문은 재제작으로 확인 중에 돌아와도 취소할 수 없어 '확인 중에만'이라고 하지 않는다
const BEFORE_PRINTING = '주문 취소는 파일 확인이 끝나기 전까지 할 수 있어요.';
const PRINTED = '출력을 시작한 주문은 취소할 수 없어요.';
const UNCONFIRMED: CancelFailure = {
  message: '취소 여부를 확인하지 못했어요. 잠시 후 다시 시도해주세요.',
  blocked: false,
  refresh: true,
};

function cancelFailure(error: unknown): CancelFailure {
  if (!isApiError(error) || error.status === 0 || error.status >= 500) {
    return UNCONFIRMED;
  }
  if (error.code === 'INVALID_STATUS_TRANSITION') {
    return { message: STATUS_CHANGED, blocked: true, refresh: true };
  }
  if (error.status === 404) {
    return {
      message: '주문을 찾을 수 없어요. 내 주문 목록에서 다시 확인해주세요.',
      blocked: true,
      refresh: true,
    };
  }
  if (error.status === 401 || error.status === 403) {
    return {
      message:
        error.status === 401
          ? '로그인이 만료됐어요. 다시 로그인해주세요.'
          : '이 주문을 취소할 권한이 없어요.',
      blocked: true,
      refresh: true,
    };
  }
  if (error.code === 'IDEMPOTENCY_KEY_IN_PROGRESS') {
    return {
      message: '취소 요청을 처리하고 있어요. 잠시 후 다시 확인해주세요.',
      blocked: false,
      refresh: true,
    };
  }
  return {
    message: '주문을 취소하지 못했어요. 잠시 후 다시 시도해주세요.',
    blocked: false,
    refresh: false,
  };
}

export function OrderCancelAction({
  order,
  stale,
  onRefreshOrder,
  onCancelled,
}: Readonly<{
  order: OrderDetail;
  stale: boolean;
  onRefreshOrder: () => void;
  onCancelled: () => void;
}>) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<CancelFailure | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const sending = useRef(false);
  const attemptKey = useRef<string | null>(null);
  const resultRef = useRef<HTMLParagraphElement>(null);
  const printed =
    order.printingStartedAt !== null ||
    order.status === 'PRINTING' ||
    order.status === 'COMPLETED';
  const productionStarted =
    order.printingStartedAt !== null ||
    order.status === 'QUEUED' ||
    order.status === 'PRINTING' ||
    order.status === 'COMPLETED';
  const ended =
    order.status === 'SHIPPED' ||
    order.status === 'CANCELLED' ||
    order.status === 'REJECTED';
  const cancellable =
    (order.status === 'RECEIVED' || order.status === 'REVIEWING') &&
    !productionStarted;
  const canSubmit = cancellable && !stale && !failure?.blocked;
  const message =
    failure?.blocked || cancellable
      ? failure?.message
      : order.status === 'CANCELLED'
        ? '이미 취소된 주문이에요.'
        : STATUS_CHANGED;

  const submit = async () => {
    if (!canSubmit || sending.current) return;
    sending.current = true;
    setPending(true);
    setFailure(null);
    // 응답을 받지 못한 요청은 같은 키로 보내 이력이 중복되지 않게 한다.
    try {
      attemptKey.current ??= createIdempotencyKey();
      const change = await cancelOrder(order.orderNo, attemptKey.current);
      if (
        change.toStatus === 'CANCELLED' &&
        (change.applied || change.notAppliedReason === 'DUPLICATE')
      ) {
        setResult(
          change.applied ? '주문을 취소했어요.' : '이미 취소된 주문이에요.',
        );
        setOpen(false);
        onCancelled();
      } else {
        setFailure(UNCONFIRMED);
        onRefreshOrder();
      }
    } catch (error) {
      if (
        isApiError(error) &&
        error.status >= 400 &&
        error.status < 500 &&
        error.code !== 'IDEMPOTENCY_KEY_IN_PROGRESS'
      ) {
        attemptKey.current = null;
      }
      const next = cancelFailure(error);
      setFailure(next);
      if (next.refresh) onRefreshOrder();
    } finally {
      sending.current = false;
      setPending(false);
    }
  };

  return (
    <>
      {result && (
        <p ref={resultRef} tabIndex={-1} role="status" className="text-label">
          {result}
        </p>
      )}
      {productionStarted && !ended && !result && (
        <p className="justify-self-end text-label text-muted-foreground">
          <Sentences text={printed ? PRINTED : BEFORE_PRINTING} />
        </p>
      )}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!sending.current) setOpen(next);
        }}
      >
        {cancellable && !result && (
          // 언제까지 취소할 수 있는지 취소할 수 없게 되기 전에 알린다(파일 확인을 시작하면 취소할 수 없다)
          <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
            <p className="text-label text-muted-foreground">
              파일 확인이 끝나기 전까지 취소할 수 있어요
            </p>
            <DialogTrigger asChild>
              <Button variant="quiet" disabled={stale}>
                주문 취소
              </Button>
            </DialogTrigger>
          </div>
        )}
        <DialogContent
          onCloseAutoFocus={(event) => {
            if (!resultRef.current) return;
            event.preventDefault();
            resultRef.current.focus();
          }}
        >
          <DialogHeader showCloseButton={false}>
            <DialogTitle>주문을 취소할까요?</DialogTitle>
            <DialogDescription>
              취소한 주문은 되돌릴 수 없어요.
              {order.paymentStatus === 'PAID' &&
                ' 결제 상태는 취소 후 환불 대기로 바뀌어요.'}
            </DialogDescription>
          </DialogHeader>
          {message && (
            <DialogBody>
              <p
                role="alert"
                className="rounded-card bg-danger-bg px-3 py-2.5 text-label text-danger"
              >
                {message}
              </p>
            </DialogBody>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button disabled={pending}>돌아가기</Button>
            </DialogClose>
            <Button
              variant="danger"
              disabled={!canSubmit}
              loading={pending}
              loadingText="취소하는 중"
              onClick={() => void submit()}
            >
              주문 취소하기
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
