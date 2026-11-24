'use client';

import { useId, useState, type FormEvent, type ReactNode } from 'react';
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
import type { MoneyRecordFailure } from '../utils/money-record-error';
import {
  nowAsKstInput,
  type MoneyFieldErrors,
} from '../utils/payment-confirm-form';

/** 수단 기본값. MVP는 수동 입금 · 환불이라 계좌이체가 기본이다 */
const DEFAULT_METHOD = '계좌이체';

/**
 * 입금 확인 · 환불 완료 기록 대화상자의 틀. 입력은 열 때마다 새로 채워지고(닫히면 폼을 내린다),
 * 요청 중에는 닫히지 않아 결과를 놓치지 않는다.
 */
export function MoneyRecordDialog({
  open,
  pending,
  onOpenChange,
  onCloseAutoFocus,
  children,
}: Readonly<{
  open: boolean;
  /** 요청 중이면 닫기 · 중복 제출을 막는다 */
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  /** 닫힐 때 포커스를 어디로 돌릴지. 안 주면 연 버튼으로 돌아가고, 처리 결과 안내가 있으면 거기로 옮긴다(focusOutcomeOnClose) */
  onCloseAutoFocus?: (event: Event) => void;
  children: ReactNode;
}>) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        {open && children}
      </DialogContent>
    </Dialog>
  );
}

/** 폼에 적힌 그대로의 값. at은 시각 입력란(datetime-local, 한국 시간) 값이다 */
export type MoneyRecordValues = {
  amount: string;
  method: string;
  at: string;
  memo: string;
};

type Validated<Body, AtKey extends string> =
  { ok: true; body: Body } | { ok: false; errors: MoneyFieldErrors<AtKey> };

type FormProps<Body, AtKey extends string> = {
  title: string;
  /** 제목 아래 설명. 주문번호와 처리하면 바뀌는 것을 적는다 */
  description: ReactNode;
  /** 칸 이름. 예: 입금액 (원) · 결제 수단 · 입금 시각 */
  labels: { amount: string; method: string; at: string };
  /** 시각 입력란의 name. 오류 키와 같다(paidAt · refundedAt) */
  atName: AtKey;
  /** 금액 칸 아래 안내. 어떤 금액과 같아야 하는지 적는다 */
  amountDescription: ReactNode;
  /** 보내기 버튼 문구와 요청 중 문구 */
  submitText: string;
  loadingText: string;
  pending: boolean;
  /** 서버가 거절한 이유. 입력 검증 오류와 별개로 대화상자 안에 보인다 */
  failure: MoneyRecordFailure | null;
  validate: (values: MoneyRecordValues) => Validated<Body, AtKey>;
  onSubmit: (body: Body) => void;
};

/**
 * 금액 · 수단 · 시각 · 메모를 받는 폼. 실패하면 입력을 둔 채 이유를 보여 주고,
 * 입력이 틀리면 첫 오류 입력으로 포커스를 옮긴다 (Field 계약).
 */
export function MoneyRecordForm<Body, AtKey extends string>({
  title,
  description,
  labels,
  atName,
  amountDescription,
  submitText,
  loadingText,
  pending,
  failure,
  validate,
  onSubmit,
}: Readonly<FormProps<Body, AtKey>>) {
  const formId = useId();
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState(DEFAULT_METHOD);
  const [at, setAt] = useState(() => nowAsKstInput());
  const [memo, setMemo] = useState('');
  const [errors, setErrors] = useState<MoneyFieldErrors<AtKey>>({});

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const result = validate({ amount, method, at, memo });
    if (!result.ok) {
      setErrors(result.errors);
      // 첫 오류 입력으로 포커스를 옮긴다 (Field 계약)
      const first = (['amount', 'method', atName] as const).find(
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
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <DialogBody>
        <form
          id={formId}
          onSubmit={submit}
          noValidate
          className="grid gap-4 py-3"
        >
          <Field
            label={labels.amount}
            error={amountError}
            description={amountDescription}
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
          <Field label={labels.method} error={errors.method}>
            <Input
              name="method"
              autoComplete="off"
              value={method}
              onChange={(event) => setMethod(event.target.value)}
              disabled={pending}
            />
          </Field>
          <Field
            label={labels.at}
            error={errors[atName]}
            description="한국 시간 기준이에요."
          >
            <Input
              name={atName}
              type="datetime-local"
              value={at}
              onChange={(event) => setAt(event.target.value)}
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
          loadingText={loadingText}
        >
          {submitText}
        </Button>
      </DialogFooter>
    </>
  );
}
