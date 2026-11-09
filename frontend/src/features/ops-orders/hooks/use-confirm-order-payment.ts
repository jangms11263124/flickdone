'use client';

import { useCallback, useRef, useState } from 'react';
import { createIdempotencyKey, isApiError } from '@/lib/api';
import {
  confirmOrderPayment,
  type ConfirmedOrderPayment,
  type ConfirmOrderPaymentRequest,
} from '../api/order-payment-api';
import {
  paymentConfirmFailure,
  type PaymentConfirmFailure,
} from '../utils/payment-confirm-error';

export type ConfirmPaymentResult =
  | { ok: true; payment: ConfirmedOrderPayment }
  | { ok: false; failure: PaymentConfirmFailure };

/**
 * 입금 확인 요청 (POST /orders/{orderNo}/payments/confirm). 주문 대금(ORDER)과 재제작 추가 청구(REMAKE)는 본문의 purpose로 나뉜다.
 * 같은 입력을 다시 보낼 때는 같은 Idempotency-Key를 써서, 응답을 못 받은 요청이 두 번 기록되지 않게 한다 (docs/api.md 0장).
 * - 서버가 분명히 거절했으면(4xx, 처리 중 제외) 다음 시도는 새 키로 보낸다. 처리 중 · 연결 실패 · 5xx는 같은 키로 다시 보낸다.
 * - 입력이 달라지면 같은 키를 쓸 수 없으므로(IDEMPOTENCY_KEY_REUSED) 새 키로 보낸다.
 * 요청 중에 또 부르면 보내지 않는다(null).
 */
export function useConfirmOrderPayment(orderNo: string) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<PaymentConfirmFailure | null>(null);
  const attempt = useRef<{ signature: string; key: string } | null>(null);
  // 같은 틱에 두 번 눌려도 요청은 하나만 (버튼이 잠기기 전)
  const sending = useRef(false);

  const confirm = useCallback(
    async (
      body: ConfirmOrderPaymentRequest,
    ): Promise<ConfirmPaymentResult | null> => {
      if (sending.current) return null;
      sending.current = true;
      setPending(true);
      setFailure(null);
      const signature = JSON.stringify(body);
      if (attempt.current?.signature !== signature) {
        attempt.current = { signature, key: createIdempotencyKey() };
      }
      try {
        const payment = await confirmOrderPayment(
          orderNo,
          body,
          attempt.current.key,
        );
        attempt.current = null;
        return { ok: true, payment };
      } catch (error) {
        if (
          isApiError(error) &&
          error.status >= 400 &&
          error.status < 500 &&
          error.code !== 'IDEMPOTENCY_KEY_IN_PROGRESS'
        ) {
          attempt.current = null;
        }
        const next = paymentConfirmFailure(error, body.purpose);
        setFailure(next);
        return { ok: false, failure: next };
      } finally {
        sending.current = false;
        setPending(false);
      }
    },
    [orderNo],
  );

  const clearFailure = useCallback(() => setFailure(null), []);
  return { confirm, pending, failure, clearFailure };
}
