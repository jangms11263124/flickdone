import type { CompleteOrderRefundRequest } from '../api/order-payment-api';
import {
  PAYMENT_METHOD_MAX,
  kstInputToIso,
  parseAmount,
} from './payment-confirm-form';

/** 환불 완료 폼의 입력 (화면에 적힌 그대로) */
export type RefundCompleteInput = {
  amount: string;
  method: string;
  /** `datetime-local` 값. 한국 시간 'YYYY-MM-DDTHH:mm' */
  refundedAt: string;
  memo: string;
};

export type RefundCompleteErrors = Partial<
  Record<'amount' | 'method' | 'refundedAt', string>
>;

type Validated =
  | { ok: true; body: CompleteOrderRefundRequest }
  | { ok: false; errors: RefundCompleteErrors };

/**
 * 보내기 전 기본 검증(서버 검증과 같은 형식 검사만). 환불액이 결제 금액과 같은지는 서버가 판단하고(PAYMENT_AMOUNT_MISMATCH),
 * 화면은 그 응답을 환불액 칸에 보인다. 메모는 비어 있으면 보내지 않는다. 입력 형식은 입금 확인과 같다.
 */
export function validateRefundComplete(input: RefundCompleteInput): Validated {
  const errors: RefundCompleteErrors = {};

  const amount = parseAmount(input.amount);
  if (input.amount.trim() === '') {
    errors.amount = '환불액을 입력해주세요.';
  } else if (amount === null) {
    errors.amount = '환불액은 숫자만 입력해주세요.';
  } else if (amount <= 0) {
    errors.amount = '환불액은 0보다 커야 해요.';
  }

  const method = input.method.trim();
  if (method === '') {
    errors.method = '환불 수단을 입력해주세요.';
  } else if (method.length > PAYMENT_METHOD_MAX) {
    errors.method = `환불 수단은 ${PAYMENT_METHOD_MAX}자 이하로 적어주세요.`;
  }

  const refundedAt = kstInputToIso(input.refundedAt);
  if (input.refundedAt.trim() === '' || refundedAt === null) {
    errors.refundedAt = '환불 시각을 입력해주세요.';
  }

  if (
    amount === null ||
    refundedAt === null ||
    Object.keys(errors).length > 0
  ) {
    return { ok: false, errors };
  }
  const memo = input.memo.trim();
  return {
    ok: true,
    body: {
      amountKrw: amount,
      method,
      refundedAt,
      ...(memo !== '' && { memo }),
    },
  };
}
