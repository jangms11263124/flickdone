import type { CatalogNames } from '@/features/quotes/api/quote-sheet-api';
import { formatMoney, formatMonthDay } from '@/lib/format';
import type {
  OrderDetail,
  OrderItem,
  OrderPayment,
} from '../api/order-detail-api';

const DECIMAL = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 3 });

const ORIENTATION_LABEL: Record<OrderItem['orientation'], string> = {
  ORIGINAL: '원래 방향',
  X_UP: 'X축 세움',
  Y_UP: 'Y축 세움',
};

// 명세에 없는 값이 와도 화면이 깨지지 않게 코드 그대로 보인다 (status-display.ts와 같은 방침)
export function orientationLabel(code: string) {
  return Object.hasOwn(ORIENTATION_LABEL, code)
    ? ORIENTATION_LABEL[code as OrderItem['orientation']]
    : code;
}

/** 품목 조건 문구: 재질 · 고른 후공정(모든 품목에 들어가는 기본 후공정 제외) · 레이어 두께. 이름을 못 받았으면 code 그대로 */
export function itemConditionParts(
  item: Pick<OrderItem, 'materialCode' | 'finishCodes' | 'layerHeightMm'>,
  names: CatalogNames | null,
) {
  const material = names?.materials.get(item.materialCode) ?? item.materialCode;
  const finishes = item.finishCodes
    .filter((code) => !names?.finishes.get(code)?.required)
    .map((code) => names?.finishes.get(code)?.name ?? code);
  return [
    material,
    ...finishes,
    `레이어 ${DECIMAL.format(item.layerHeightMm)} mm`,
  ];
}

/** 0.1 → '10%' */
export function vatPercent(vatRate: number) {
  return `${DECIMAL.format(vatRate * 100)}%`;
}

/**
 * 납기 줄. 고객 응답에는 주문 전체의 예상 납기 날짜가 없다. 재제작 납기(remakeCharge.dueDate)가 있으면 그 날짜를,
 * 아니면 제작 기간(영업일)만 알려 준다. 날짜가 BE에 생기면 이 함수만 바꾼다
 */
export function expectedDueText(
  order: Pick<OrderDetail, 'remakeCharge' | 'leadTimeBusinessDays'>,
) {
  if (order.remakeCharge.dueDate) {
    return formatMonthDay(order.remakeCharge.dueDate);
  }
  return order.leadTimeBusinessDays === null
    ? null
    : `제작 기간 ${order.leadTimeBusinessDays}영업일`;
}

/** 재제작 추가 청구를 보일지: 되돌아간 적이 있거나 청구가 생겼을 때 */
export function hasRemake(
  order: Pick<OrderDetail, 'remakeCount' | 'remakeCharge'>,
) {
  return order.remakeCount > 0 || order.remakeCharge.totalKrw > 0;
}

/** 재제작 추가 청구 합계(공급가 + 부가세) */
export function remakeChargeTotal(order: Pick<OrderDetail, 'remakeCharge'>) {
  return order.remakeCharge.totalKrw + order.remakeCharge.vatKrw;
}

const PAYMENT_LABEL = {
  PAYMENT: { ORDER: '주문 대금 결제', REMAKE: '재제작 추가 결제' },
  REFUND: { ORDER: '주문 대금 환불', REMAKE: '재제작 추가 환불' },
} as const;

/** 결제 · 환불 한 줄의 이름. 실패한 기록은 '실패'를 붙여 성공한 기록과 구분한다 */
export function paymentLabel(payment: OrderPayment) {
  const kind = Object.hasOwn(PAYMENT_LABEL, payment.kind)
    ? PAYMENT_LABEL[payment.kind]
    : null;
  const base =
    kind && Object.hasOwn(kind, payment.purpose)
      ? kind[payment.purpose]
      : `${payment.kind} ${payment.purpose}`;
  return payment.status === 'FAILED' ? `${base} 실패` : base;
}

/** 금액 앞 부호. 환불은 빼기 */
export function paymentAmountText(payment: OrderPayment) {
  const money = formatMoney(payment.amountKrw);
  return payment.kind === 'REFUND' ? `−${money}` : money;
}
