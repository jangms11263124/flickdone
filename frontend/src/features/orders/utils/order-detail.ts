import type { StatusAudience } from '@/components/status/status-display';
import type { CatalogNames } from '@/features/quotes/api/quote-sheet-api';
import {
  finishLabels,
  UNKNOWN_MATERIAL_LABEL,
} from '@/features/quotes/utils/catalog-label';
import {
  dfmRuleName,
  operatorDfmRuleName,
} from '@/features/quotes/utils/quote-sheet';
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

// 명세에 없는 값이 와도 화면이 깨지지 않게 한다. 고객 화면은 읽을 수 없는 코드 대신 대체 문구, 운영자 화면(10)은 코드 그대로
export function orientationLabel(
  code: string,
  audience: StatusAudience = 'customer',
) {
  if (Object.hasOwn(ORIENTATION_LABEL, code)) {
    return ORIENTATION_LABEL[code as OrderItem['orientation']];
  }
  return audience === 'operator' ? code : '지정한 방향';
}

/**
 * 품목 조건 문구: 재질 · 고른 후공정(모든 품목에 들어가는 기본 후공정 제외) · 레이어 두께.
 * 이름을 못 받았으면 고객 화면은 코드 대신 대체 문구(catalog-label.ts), 운영자 화면(10)은 코드 그대로
 */
export function itemConditionParts(
  item: Pick<OrderItem, 'materialCode' | 'finishCodes' | 'layerHeightMm'>,
  names: CatalogNames | null,
  audience: StatusAudience = 'customer',
) {
  const operator = audience === 'operator';
  const material =
    names?.materials.get(item.materialCode) ??
    (operator ? item.materialCode : UNKNOWN_MATERIAL_LABEL);
  const codes = item.finishCodes.filter(
    (code) => !names?.finishes.get(code)?.required,
  );
  const finishes = operator
    ? codes.map((code) => names?.finishes.get(code)?.name ?? code)
    : finishLabels(codes.map((code) => names?.finishes.get(code)?.name));
  return [
    material,
    ...finishes,
    `레이어 ${DECIMAL.format(item.layerHeightMm)} mm`,
  ];
}

const REVIEW_FLAG_LABEL: Record<string, string> = {
  DUE_DATE_AT_RISK: '예상 납기가 희망 납기보다 늦어요',
};

/**
 * 검토 표시(reviewFlags) 문구. 명세에 없는 값이 와도 화면이 깨지지 않게 한다.
 * 고객 화면은 코드 대신 대체 문구, 운영자 화면(10)은 코드 그대로
 */
export function reviewFlagLabel(
  code: string,
  audience: StatusAudience = 'customer',
) {
  if (Object.hasOwn(REVIEW_FLAG_LABEL, code)) return REVIEW_FLAG_LABEL[code];
  return audience === 'operator' ? code : '운영자가 확인할 내용이 있어요';
}

/** 품목 DFM 경고 동의 규칙 이름들('최소 벽 두께 · 과다 서포트'). 동의한 규칙이 없으면 null */
export function acknowledgedRuleText(
  item: Pick<OrderItem, 'acknowledgedWarnRules'>,
  audience: StatusAudience = 'customer',
) {
  const name = audience === 'operator' ? operatorDfmRuleName : dfmRuleName;
  return item.acknowledgedWarnRules.length === 0
    ? null
    : item.acknowledgedWarnRules.map((code) => name(code)).join(' · ');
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
 * 입금 계좌 · 청구 금액 · "입금이 확인되면 제작을 시작해요" 안내를 보일지. 결제 전인 진행 중 주문(UNPAID)에만 보이되,
 * 아래 둘이면 보이지 않는다. 결제를 이미 한 고객이 다시 입금해야 한다고 오해하지 않게 하기 위해서다.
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

const PAYMENT_KIND_LABEL = { PAYMENT: '결제', REFUND: '환불' } as const;

/**
 * 결제 · 환불 한 줄의 이름. 실패한 기록은 '실패'를 붙여 성공한 기록과 구분한다.
 * 명세에 없는 값이면 고객 화면은 코드 대신 '결제' · '환불'(그것도 모르면 '결제 기록'), 운영자 화면(10)은 코드 그대로
 */
export function paymentLabel(
  payment: OrderPayment,
  audience: StatusAudience = 'customer',
) {
  const known = Object.hasOwn(PAYMENT_LABEL, payment.kind);
  const kind = known ? PAYMENT_LABEL[payment.kind] : null;
  const base =
    kind && Object.hasOwn(kind, payment.purpose)
      ? kind[payment.purpose]
      : audience === 'operator'
        ? `${payment.kind} ${payment.purpose}`
        : known
          ? PAYMENT_KIND_LABEL[payment.kind]
          : '결제 기록';
  return payment.status === 'FAILED' ? `${base} 실패` : base;
}

/** 금액 앞 부호. 환불은 빼기 */
export function paymentAmountText(payment: OrderPayment) {
  const money = formatMoney(payment.amountKrw);
  return payment.kind === 'REFUND' ? `−${money}` : money;
}
