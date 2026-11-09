import { formatKstDateTime } from '@/lib/format';
import type { ConfirmOrderPaymentRequest } from '../api/order-payment-api';

/** 서버 검증(docs/api.md 8장 · backend order-payment.schema)과 같다: 공백을 뺀 1~40자 */
export const PAYMENT_METHOD_MAX = 40;

/** 입금 확인 폼의 입력 (화면에 적힌 그대로) */
export type PaymentConfirmInput = {
  amount: string;
  method: string;
  /** `datetime-local` 값. 한국 시간 'YYYY-MM-DDTHH:mm' */
  paidAt: string;
  memo: string;
};

export type PaymentConfirmErrors = Partial<
  Record<'amount' | 'method' | 'paidAt', string>
>;

/** 지금을 입력란(datetime-local) 값으로. 입금 시각 기본값이다 (한국 시간) */
export function nowAsKstInput(now: Date = new Date()): string {
  return formatKstDateTime(now.toISOString()).replace(' ', 'T');
}

/** 입력란의 한국 시간 'YYYY-MM-DDTHH:mm'(초가 있어도 된다) → UTC ISO. 읽을 수 없으면 null */
export function kstInputToIso(value: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2}))?$/.exec(value);
  if (!match) return null;
  const date = new Date(`${match[1]}:${match[2] ?? '00'}+09:00`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** '1,821,160' · ' 1821160 ' → 1821160. 숫자만 있는 양의 안전한 정수가 아니면 null */
export function parseAmount(text: string): number | null {
  const digits = text.replaceAll(',', '').trim();
  if (!/^\d+$/.test(digits)) return null;
  const amount = Number(digits);
  return Number.isSafeInteger(amount) ? amount : null;
}

type Validated =
  | { ok: true; body: ConfirmOrderPaymentRequest }
  | { ok: false; errors: PaymentConfirmErrors };

/** 입금 확인의 목적: 주문 대금 · 고객 귀책 재제작 추가 청구 (docs/api.md 8장) */
export type PaymentPurpose = NonNullable<ConfirmOrderPaymentRequest['purpose']>;

/**
 * 보내기 전 기본 검증(서버 검증과 같은 형식 검사만). 금액이 청구 금액과 같은지는 서버가 판단하고(PAYMENT_AMOUNT_MISMATCH),
 * 화면은 그 응답을 입금액 칸에 보인다. 메모는 비어 있으면 보내지 않는다. 목적은 본문 `purpose`로 그대로 보낸다
 */
export function validatePaymentConfirm(
  input: PaymentConfirmInput,
  purpose: PaymentPurpose = 'ORDER',
): Validated {
  const errors: PaymentConfirmErrors = {};

  const amount = parseAmount(input.amount);
  if (input.amount.trim() === '') {
    errors.amount = '입금액을 입력해주세요.';
  } else if (amount === null) {
    errors.amount = '입금액은 숫자만 입력해주세요.';
  } else if (amount <= 0) {
    errors.amount = '입금액은 0보다 커야 해요.';
  }

  const method = input.method.trim();
  if (method === '') {
    errors.method = '결제 수단을 입력해주세요.';
  } else if (method.length > PAYMENT_METHOD_MAX) {
    errors.method = `결제 수단은 ${PAYMENT_METHOD_MAX}자 이하로 적어주세요.`;
  }

  const paidAt = kstInputToIso(input.paidAt);
  if (input.paidAt.trim() === '' || paidAt === null) {
    errors.paidAt = '입금 시각을 입력해주세요.';
  }

  if (amount === null || paidAt === null || Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  const memo = input.memo.trim();
  return {
    ok: true,
    body: {
      amountKrw: amount,
      method,
      paidAt,
      purpose,
      ...(memo !== '' && { memo }),
    },
  };
}
