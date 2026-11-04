'use client';

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { createIdempotencyKey, isApiError } from '@/lib/api';
import { createOrder } from '../api/order-api';
import type { QuoteSheet } from '../api/quote-sheet-api';
import {
  orderErrorMessage,
  type OrderFailure,
} from '../utils/order-error-message';

/**
 * 05-3 주문 확정 (POST /orders). 성공하면 07 주문 상세(/orders/[orderNo])로 간다.
 * 다시 눌러도 같은 주문 요청이면 같은 Idempotency-Key로 보내 주문이 두 번 생기지 않는다 (docs/api.md 0장 멱등성)
 */
export function usePlaceOrder(quote: QuoteSheet) {
  const router = useRouter();
  const [placing, startPlacing] = useTransition();
  const [failure, setFailure] = useState<OrderFailure | null>(null);
  const key = useRef<string | null>(null);
  // 같은 틱에 두 번 눌려도 요청은 하나만 (버튼이 잠기기 전)
  const sending = useRef(false);

  const nameOf = (itemNo: number) =>
    quote.items.find((item) => item.itemNo === itemNo)?.file.name ?? undefined;

  /** acknowledgeDfmWarnings: 경고가 있는 견적이면 모두 확인했을 때만 true로 부른다 */
  const place = (acknowledgeDfmWarnings: boolean) => {
    if (sending.current) return;
    sending.current = true;
    startPlacing(async () => {
      setFailure(null);
      key.current ??= createIdempotencyKey();
      try {
        const order = await createOrder(
          {
            quoteNo: quote.quoteNo,
            revisionNo: quote.revisionNo,
            ...(acknowledgeDfmWarnings && { acknowledgeDfmWarnings }),
          },
          key.current,
        );
        // 옮겨 가는 동안에도 버튼을 잠가 둔다
        router.push(`/orders/${encodeURIComponent(order.orderNo)}`);
      } catch (error) {
        // 서버가 분명히 거절했으면(4xx) 다음 시도는 새 키로. 처리 중 · 연결 실패 · 5xx는 같은 키로 다시
        if (
          isApiError(error) &&
          error.status >= 400 &&
          error.status < 500 &&
          error.code !== 'IDEMPOTENCY_KEY_IN_PROGRESS'
        ) {
          key.current = null;
        }
        setFailure(orderErrorMessage(error, nameOf));
        sending.current = false;
      }
    });
  };

  return { place, placing, failure };
}
