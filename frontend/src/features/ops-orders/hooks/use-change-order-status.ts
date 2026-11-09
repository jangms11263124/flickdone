'use client';

import { useCallback, useRef, useState } from 'react';
import { createIdempotencyKey, isApiError } from '@/lib/api';
import {
  changeOrderStatus,
  type ChangedOrderStatus,
  type OpsStatusChange,
} from '../api/order-status-api';
import {
  statusChangeFailure,
  type StatusChangeFailure,
} from '../utils/status-transition-error';

export type ChangeStatusResult =
  | { ok: true; change: ChangedOrderStatus }
  | { ok: false; failure: StatusChangeFailure };

/**
 * 주문 상태 바꾸기 요청 (POST /orders/{orderNo}/status-events).
 * 같은 주문에 같은 본문을 다시 보낼 때는 같은 Idempotency-Key를 써서, 응답을 못 받은 요청이 두 번 기록되지 않게 한다 (docs/api.md 0장).
 * - 서버가 분명히 거절했으면(4xx, 처리 중 제외) 다음 시도는 새 키로 보낸다. 처리 중 · 연결 실패 · 5xx는 같은 키로 다시 보낸다.
 *   (상태에 따라 달라지는 409는 서버가 키에 저장하지 않아, 같은 키여도 다시 판정되지만 새 키가 더 단순하다)
 * - 목표 상태나 반려 사유를 바꾸면 같은 키를 쓸 수 없으므로(IDEMPOTENCY_KEY_REUSED) 새 키로 보낸다.
 * 요청 중에 또 부르면 보내지 않는다(null).
 */
export function useChangeOrderStatus(orderNo: string) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<StatusChangeFailure | null>(null);
  const attempt = useRef<{
    orderNo: string;
    body: OpsStatusChange;
    key: string;
  } | null>(null);
  // 같은 틱에 두 번 눌려도 요청은 하나만 (버튼이 잠기기 전)
  const sending = useRef(false);

  const change = useCallback(
    async (body: OpsStatusChange): Promise<ChangeStatusResult | null> => {
      if (sending.current) return null;
      sending.current = true;
      setPending(true);
      setFailure(null);
      if (
        attempt.current?.orderNo !== orderNo ||
        attempt.current.body.toStatus !== body.toStatus ||
        attempt.current.body.reason !== body.reason
      ) {
        attempt.current = { orderNo, body, key: createIdempotencyKey() };
      }
      try {
        const result = await changeOrderStatus(
          orderNo,
          body,
          attempt.current.key,
        );
        attempt.current = null;
        return { ok: true, change: result };
      } catch (error) {
        if (
          isApiError(error) &&
          error.status >= 400 &&
          error.status < 500 &&
          error.code !== 'IDEMPOTENCY_KEY_IN_PROGRESS'
        ) {
          attempt.current = null;
        }
        const next = statusChangeFailure(error);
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
  return { change, pending, failure, clearFailure };
}
