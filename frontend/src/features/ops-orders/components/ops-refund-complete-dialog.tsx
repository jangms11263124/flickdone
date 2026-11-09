'use client';

import { useId, useState, type FormEvent } from 'react';
import { Money } from '@/components/ui/amount';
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
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { CompleteOrderRefundRequest } from '../api/order-payment-api';
import { nowAsKstInput } from '../utils/payment-confirm-form';
import type { RefundCompleteFailure } from '../utils/refund-complete-error';
import {
  validateRefundComplete,
  type RefundCompleteErrors,
} from '../utils/refund-complete-form';

/** 환불 시각 기본값은 지금이지만, 실제 환불 시각이 따로 있으면 고친다. 환불 수단은 MVP의 수동 환불 기준 기본값이다 */
const DEFAULT_METHOD = '계좌이체';

type Props = {
  open: boolean;
  orderNo: string;
  /** 고객이 결제한 금액(부가세 포함). 결제 내역에서 하나로 정해질 때만 있고, 다시 계산하지 않는다 */
  paidAmount: number | null;
  /** 요청 중이면 닫기 · 중복 제출을 막는다 */
  pending: boolean;
  /** 서버가 거절한 이유. 입력 검증 오류와 별개로 대화상자 안에 보인다 */
  failure: RefundCompleteFailure | null;
  onOpenChange: (open: boolean) => void;
  /** 닫힐 때 포커스를 어디로 돌릴지. 안 주면 연 버튼으로 돌아가고, 처리 결과 안내가 있으면 거기로 옮긴다(focusOutcomeOnClose) */
  onCloseAutoFocus?: (event: Event) => void;
  onSubmit: (body: CompleteOrderRefundRequest) => void;
};

/**
 * 환불 완료 기록 대화상자. 운영자가 외부에서 이미 환불한 금액 · 수단 · 시각 · 메모를 받는다. 이 화면은 환불을 실행하지 않는다.
 * 입력은 열 때마다 새로 채워지고, 요청 중에는 닫히지 않아 결과를 놓치지 않는다. 실패하면 입력을 둔 채 이유를 보여 준다.
 */
export function OpsRefundCompleteDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
  pending,
  ...form
}: Readonly<Props>) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        {open && <RefundForm pending={pending} {...form} />}
      </DialogContent>
    </Dialog>
  );
}

function RefundForm({
  orderNo,
  paidAmount,
  pending,
  failure,
  onSubmit,
}: Readonly<Omit<Props, 'open' | 'onOpenChange' | 'onCloseAutoFocus'>>) {
  const formId = useId();
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState(DEFAULT_METHOD);
  const [refundedAt, setRefundedAt] = useState(() => nowAsKstInput());
  const [memo, setMemo] = useState('');
  const [errors, setErrors] = useState<RefundCompleteErrors>({});

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const result = validateRefundComplete({
      amount,
      method,
      refundedAt,
      memo,
    });
    if (!result.ok) {
      setErrors(result.errors);
      // 첫 오류 입력으로 포커스를 옮긴다 (Field 계약)
      const first = (['amount', 'method', 'refundedAt'] as const).find(
        (name) => result.errors[name],
      );
      event.currentTarget
        .querySelector<HTMLInputElement>(`[name="${first}"]`)
        ?.focus();
      return;
    }
    setErrors({});
    onSubmit(result.body);
  };

  const amountError =
    errors.amount ??
    (failure?.field === 'amount' ? failure.message : undefined);
  const generalError = failure && failure.field === undefined ? failure : null;

  return (
    <>
      <DialogHeader showCloseButton={false}>
        <DialogTitle>환불 완료를 기록할까요?</DialogTitle>
        <DialogDescription>
          주문 <span className="font-mono">{orderNo}</span> · 고객에게 실제로
          환불한 뒤에 기록해주세요. 이 화면은 환불을 실행하지 않아요. 기록하면
          결제 상태가 환불 완료로 바뀌고 고객에게 환불 완료 알림이 가요. 기록한
          뒤에는 이 화면에서 되돌릴 수 없어요.
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <form
          id={formId}
          onSubmit={submit}
          noValidate
          className="grid gap-4 py-3"
        >
          <Field
            label="환불액 (원)"
            error={amountError}
            description={
              paidAmount === null ? (
                '결제한 금액(부가세 포함) 전액과 같아야 해요.'
              ) : (
                <>
                  결제한 금액(부가세 포함) <Money amount={paidAmount} /> 전액과
                  같아야 해요. 일부만 환불하는 것은 지원하지 않아요.
                </>
              )
            }
          >
            <Input
              name="amount"
              inputMode="numeric"
              autoComplete="off"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              disabled={pending}
            />
          </Field>
          <Field label="환불 수단" error={errors.method}>
            <Input
              name="method"
              autoComplete="off"
              value={method}
              onChange={(event) => setMethod(event.target.value)}
              disabled={pending}
            />
          </Field>
          <Field
            label="환불 시각"
            error={errors.refundedAt}
            description="한국 시간 기준이에요."
          >
            <Input
              name="refundedAt"
              type="datetime-local"
              value={refundedAt}
              onChange={(event) => setRefundedAt(event.target.value)}
              disabled={pending}
            />
          </Field>
          <Field
            label="메모 (선택)"
            description="운영자만 보는 메모예요. 고객에게는 보이지 않아요."
          >
            <Textarea
              name="memo"
              value={memo}
              onChange={(event) => setMemo(event.target.value)}
              disabled={pending}
            />
          </Field>
          {generalError && (
            <p role="alert" className="text-label text-danger">
              {generalError.message}
            </p>
          )}
        </form>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button disabled={pending}>취소</Button>
        </DialogClose>
        <Button
          type="submit"
          form={formId}
          variant="primary"
          loading={pending}
          loadingText="기록하는 중"
        >
          환불 완료 기록하기
        </Button>
      </DialogFooter>
    </>
  );
}
