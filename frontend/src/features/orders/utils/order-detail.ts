import type { CatalogNames } from '@/features/quotes/api/quote-sheet-api';
import { dfmRuleName } from '@/features/quotes/utils/quote-sheet';
import { formatMoney, formatMonthDay } from '@/lib/format';
import type { AsyncResource } from '@/shared/hooks/use-async-resource';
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

const REVIEW_FLAG_LABEL: Record<string, string> = {
  DUE_DATE_AT_RISK: '예상 납기가 희망 납기보다 늦어요',
};

/** 검토 표시(reviewFlags) 문구. 명세에 없는 값이 와도 화면이 깨지지 않게 코드 그대로 보인다 */
export function reviewFlagLabel(code: string) {
  return Object.hasOwn(REVIEW_FLAG_LABEL, code)
    ? REVIEW_FLAG_LABEL[code]
    : code;
}

/** 품목 DFM 경고 동의 규칙 이름들('최소 벽 두께 · 과다 서포트'). 동의한 규칙이 없으면 null */
export function acknowledgedRuleText(
  item: Pick<OrderItem, 'acknowledgedWarnRules'>,
) {
  return item.acknowledgedWarnRules.length === 0
    ? null
    : item.acknowledgedWarnRules.map(dfmRuleName).join(' · ');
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

const ENDED_STATUSES = new Set<OrderDetail['status']>([
  'CANCELLED',
  'REJECTED',
]);

/**
 * "결제할 금액 · 결제가 확인되면 제작을 시작해요" 안내를 보일지. 결제 전인 진행 중 주문(UNPAID)에만 보이되,
 * 아래 둘이면 보이지 않는다. 결제를 이미 한 고객이 다시 결제해야 한다고 오해하지 않게 하기 위해서다.
 * - 주문 상세를 최신으로 받지 못했다(detailStale): 결제 상태가 이미 바뀌었을 수 있다
 * - 결제 내역에 성공한 주문 대금 결제가 있다: 상세가 UNPAID로 남아 있어도 결제 기록이 더 새롭다
 */
export function shouldAskPayment(
  order: Pick<OrderDetail, 'status' | 'paymentStatus'>,
  payments: AsyncResource<OrderPayment[]>,
  detailStale: boolean,
) {
  if (order.paymentStatus !== 'UNPAID' || ENDED_STATUSES.has(order.status)) {
    return false;
  }
  if (detailStale) return false;
  return !(
    payments.status === 'ready' &&
    payments.data.some(
      (payment) =>
        payment.kind === 'PAYMENT' &&
        payment.purpose === 'ORDER' &&
        payment.status === 'SUCCEEDED',
    )
  );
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
