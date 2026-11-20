'use client';

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  createAddress,
  type CreateAddressBody,
} from '@/features/addresses/api/addresses-api';
import { orderPath } from '@/features/orders/utils/order-route';
import { createIdempotencyKey, isApiError } from '@/lib/api';
import { invalidFields } from '@/shared/utils/api-validation';
import { createOrder, type CreateOrderRequest } from '../api/order-api';
import type { QuoteSheet } from '../api/quote-sheet-api';
import {
  orderErrorMessage,
  type OrderFailure,
} from '../utils/order-error-message';
import {
  shippingServerErrors,
  type ServerFieldErrors,
} from '../utils/order-shipping';

/** 견적 번호 · 차수는 훅이 채운다 */
export type PlaceOrderInput = Omit<
  CreateOrderRequest,
  'quoteNo' | 'revisionNo'
>;

/**
 * 05-3 주문 확정 (POST /orders). 성공하면 07 주문 상세(/orders/[orderNo]?placed=1)로 가고, 07이 처음 한 번 '주문했어요'를 보인다.
 * 다시 눌러도 같은 주문 요청이면 같은 Idempotency-Key로 보내 주문이 두 번 생기지 않는다 (docs/api.md 0장 멱등성).
 * 받는 분 · 배송지를 고쳐 본문이 바뀌면 새 키로 보낸다(같은 키 · 다른 본문은 409 IDEMPOTENCY_KEY_REUSED).
 */
export function usePlaceOrder(quote: QuoteSheet) {
  const router = useRouter();
  const [placing, startPlacing] = useTransition();
  const [failure, setFailure] = useState<OrderFailure | null>(null);
  const key = useRef<{ value: string; body: string } | null>(null);
  // 같은 틱에 두 번 눌려도 요청은 하나만 (버튼이 잠기기 전)
  const sending = useRef(false);

  const nameOf = (itemNo: number) =>
    quote.items.find((item) => item.itemNo === itemNo)?.file.name ?? undefined;

  /**
   * acknowledgeDfmWarnings: 경고가 있는 견적이면 모두 확인했을 때만 true로 넣는다.
   * 서버가 받는 분 · 배송지 칸을 형식 오류(400)로 돌려주면 onInvalidFields로 칸 오류를 넘기고 실패 안내는 띄우지 않는다
   */
  const place = (
    input: PlaceOrderInput,
    onInvalidFields?: (errors: ServerFieldErrors) => void,
    /** 우편번호 · 주소를 직접 입력했으면 거절 문구를 '다시 찾기' 대신 '다시 확인'으로 */
    manualAddress = false,
    /** '이 배송지를 배송지 목록에 저장'을 체크했으면 주문한 뒤 저장할 배송지 (POST /me/addresses) */
    saveAddress?: CreateAddressBody,
  ) => {
    if (sending.current) return;
    sending.current = true;
    startPlacing(async () => {
      setFailure(null);
      const body: CreateOrderRequest = {
        quoteNo: quote.quoteNo,
        revisionNo: quote.revisionNo,
        ...input,
      };
      const sent = JSON.stringify(body);
      if (key.current?.body !== sent) {
        key.current = { value: createIdempotencyKey(), body: sent };
      }
      try {
        const order = await createOrder(body, key.current.value);
        // 주문은 끝났다. 배송지 저장이 실패해도(목록이 가득 참 · 연결 끊김) 주문 상세로 간다.
        // 저장하지 못한 배송지는 내 정보에서 다시 추가할 수 있다
        if (saveAddress) await createAddress(saveAddress).catch(() => null);
        // 옮겨 가는 동안에도 버튼을 잠가 둔다
        router.push(orderPath(order.orderNo, { placed: true }));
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
        const fieldErrors = shippingServerErrors(
          invalidFields(error),
          manualAddress,
        );
        if (onInvalidFields && Object.keys(fieldErrors).length > 0) {
          onInvalidFields(fieldErrors);
        } else {
          setFailure(orderErrorMessage(error, nameOf));
        }
        sending.current = false;
      }
    });
  };

  return { place, placing, failure };
}
