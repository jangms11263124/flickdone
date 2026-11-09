'use client';

import { useCallback, useRef, useState } from 'react';
import { createIdempotencyKey, isApiError } from '@/lib/api';
import {
  completeOrderRefund,
  type CompletedOrderRefund,
  type CompleteOrderRefundRequest,
} from '../api/order-payment-api';
import {
  refundCompleteFailure,
  type RefundCompleteFailure,
} from '../utils/refund-complete-error';

export type CompleteRefundResult =
  | { ok: true; refund: CompletedOrderRefund }
  | { ok: false; failure: RefundCompleteFailure };

/**
 * 환불 완료 기록 요청 (POST /orders/{orderNo}/payments/refund-complete).
 * 같은 입력을 다시 보낼 때는 같은 Idempotency-Key를 써서, 응답을 못 받은 요청이 두 번 기록되지 않게 한다 (docs/api.md 0장).
 * - 서버가 분명히 거절했으면(4xx, 처리 중 제외) 다음 시도는 새 키로 보낸다. 처리 중 · 연결 실패 · 5xx는 같은 키로 다시 보낸다.
 * - 입력이 달라지면 같은 키를 쓸 수 없으므로(IDEMPOTENCY_KEY_REUSED) 새 키로 보낸다.
 * 요청 중에 또 부르면 보내지 않는다(null).
 */
export function useCompleteOrderRefund(orderNo: string) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<RefundCompleteFailure | null>(null);
  const attempt = useRef<{ signature: string; key: string } | null>(null);
  // 같은 틱에 두 번 눌려도 요청은 하나만 (버튼이 잠기기 전)
  const sending = useRef(false);

  const complete = useCallback(
    async (
      body: CompleteOrderRefundRequest,
    ): Promise<CompleteRefundResult | null> => {
      if (sending.current) return null;
      sending.current = true;
      setPending(true);
      setFailure(null);
      const signature = JSON.stringify(body);
      if (attempt.current?.signature !== signature) {
        attempt.current = { signature, key: createIdempotencyKey() };
      }
      try {
        const refund = await completeOrderRefund(
          orderNo,
          body,
          attempt.current.key,
        );
        attempt.current = null;
        return { ok: true, refund };
      } catch (error) {
        if (
          isApiError(error) &&
          error.status >= 400 &&
          error.status < 500 &&
          error.code !== 'IDEMPOTENCY_KEY_IN_PROGRESS'
        ) {
          attempt.current = null;
        }
        const next = refundCompleteFailure(error);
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
  return { complete, pending, failure, clearFailure };
}
