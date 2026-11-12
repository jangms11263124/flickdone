import type { OrderDetail } from '@/features/orders/api/order-detail-api';
import type { OpsRemake } from '../api/order-status-api';
import { parseAmount } from './payment-confirm-form';

export type RemakeFault = OpsRemake['fault'];

/** 재제작 폼의 입력 (화면에 적힌 그대로) */
export type RemakeInput = {
  reason: string;
  /** 아직 고르지 않았으면 빈 문자열 */
  fault: RemakeFault | '';
  /** 이 주문의 전체 품목 번호(화면에 보이는 순서) */
  allItemNos: readonly string[];
  /** 재제작할 품목으로 고른 번호 */
  selectedItemNos: readonly string[];
  /** 고객 귀책 추가 청구 공급가. 비우면 서버가 재제작 품목 합계로 정한다 */
  charge: string;
};

export type RemakeErrors = Partial<
  Record<'reason' | 'fault' | 'items' | 'charge', string>
>;

type Validated =
  | { ok: true; body: OpsRemake }
  | { ok: false; errors: RemakeErrors };

/** 되돌릴 수 있는 주문 상태: 제작 중 · 제작 완료. 출고된 주문은 되돌릴 수 없다 (docs/api.md 7장) */
export function canRemake(order: Pick<OrderDetail, 'status'>) {
  return order.status === 'PRINTING' || order.status === 'COMPLETED';
}

/** 고른 품목의 공급가 합계. 추가 청구액을 비울 때 서버가 청구하는 금액의 안내용이다(서버가 다시 계산한다) */
export function selectedItemsTotal(
  items: readonly Pick<OrderDetail['items'][number], 'itemNo' | 'lineTotal'>[],
  selectedItemNos: readonly string[],
) {
  return items
    .filter((item) => selectedItemNos.includes(item.itemNo))
    .reduce((sum, item) => sum + item.lineTotal, 0);
}

/**
 * 보내기 전 기본 검증(서버 검증과 같은 형식 검사만). 사유 · 귀책 · 품목 1개 이상이 필수다.
 * - 전 품목을 골랐으면 itemNos를 보내지 않는다(생략 = 전 품목). 일부만 고르면 화면 순서대로 보낸다.
 * - 추가 청구액은 고객 귀책일 때만 받는다(회사 귀책에 보내면 서버가 400). 0은 청구 없이 되돌린다는 뜻이라 허용한다.
 */
export function validateRemake(input: RemakeInput): Validated {
  const errors: RemakeErrors = {};

  const reason = input.reason.trim();
  if (reason === '') errors.reason = '되돌림 사유를 입력해주세요.';
  if (input.fault === '') errors.fault = '귀책을 선택해주세요.';

  const selected = input.allItemNos.filter((itemNo) =>
    input.selectedItemNos.includes(itemNo),
  );
  if (selected.length === 0) errors.items = '재제작할 품목을 골라주세요.';

  let remakeChargeKrw: number | undefined;
  const charge = input.charge.trim();
  if (input.fault === 'CUSTOMER' && charge !== '') {
    const amount = parseAmount(charge);
    if (amount === null) {
      errors.charge = '추가 청구액은 숫자만 입력해주세요.';
    } else {
      remakeChargeKrw = amount;
    }
  }

  if (input.fault === '' || Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    body: {
      toStatus: 'QUEUED',
      reason,
      fault: input.fault,
      ...(selected.length < input.allItemNos.length && { itemNos: selected }),
      ...(remakeChargeKrw !== undefined && { remakeChargeKrw }),
    },
  };
}

/** 성공 알림. 고객 귀책이면 추가 청구와 새 납기 안내가 고객에게 간다 (docs/api.md 7장 되돌림) */
export function remakeDoneText(fault: RemakeFault) {
  return fault === 'CUSTOMER'
    ? '재제작으로 되돌렸어요. 고객에게 추가 청구와 새 예상 납기 안내가 가요.'
    : '재제작으로 되돌렸어요. 제작 대기에서 다시 출력할 수 있어요.';
}
