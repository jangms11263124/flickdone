import type { StatusAudience } from '@/components/status/status-display';
import type { CatalogNames } from '@/features/quotes/api/quote-sheet-api';
import {
  finishLabels,
  UNKNOWN_MATERIAL_LABEL,
} from '@/features/quotes/utils/catalog-label';
import { precisionLabel } from '@/features/quotes/utils/item-options';
import {
  dfmRuleName,
  operatorDfmRuleName,
} from '@/features/quotes/utils/quote-sheet';
import { formatKstDate, formatMoney, formatMonthDay } from '@/lib/format';
import { formatDate } from '@/lib/format-date';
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
 * 품목 조건 문구: 재질 · 고른 후공정(모든 품목에 들어가는 기본 후공정 제외) · 적층 두께.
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
  // 적층 두께: 운영자는 숫자, 고객은 고정밀을 골랐을 때만 '고정밀 출력' (S15P31D110-389)
  const layer = operator
    ? `레이어 ${DECIMAL.format(item.layerHeightMm)} mm`
    : precisionLabel(item.layerHeightMm);
  return [material, ...finishes, layer].filter((part) => part !== null);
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

/**
 * 희망 납기 칸 (5차 QA). 고른 날짜가 없으면 서버가 조회 때 계산한 예상 납기(주문일 + 제작 기간, 재제작이면 새 예상 납기)를
 * '(기본 납기)'로 보인다. 저장한 값이 아니라 재제작 · 입금에 따라 바뀐다. 둘 다 없으면(끝난 주문 등) '미입력'
 */
export function requestedDueText(
  order: Pick<OrderDetail, 'requestedDueDate' | 'expectedDueDate'>,
  audience: StatusAudience,
) {
  if (order.requestedDueDate)
    return orderDateText(order.requestedDueDate, audience);
  return order.expectedDueDate
    ? `${orderDateText(order.expectedDueDate, audience)} (기본 납기)`
    : '미입력';
}

/** 주문 화면의 날짜. 고객 화면은 '11월 20일 (금)'(lib/format-date.ts), 운영자 화면은 '11월 20일' 그대로 */
export function orderDateText(date: string, audience: StatusAudience) {
  return audience === 'customer' ? formatDate(date) : formatMonthDay(date);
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

/** 재제작 추가 청구에서 아직 입금하지 않은 금액(청구 합계 − 결제한 금액, 0 아래로는 없다) */
export function remakeAmountDue(order: Pick<OrderDetail, 'remakeCharge'>) {
  return Math.max(0, remakeChargeTotal(order) - order.remakeCharge.paidKrw);
}

/**
 * 고객이 입금해야 하는 재제작 추가 금액. 추가 결제를 기다리는 동안(pending)이고 남은 금액이 있을 때만 그 금액, 아니면 null.
 * 이때 주문 대금은 이미 결제해(PAID) 주문 대금 입금 안내(shouldAskPayment)는 켜지지 않는다
 */
export function remakeDepositAmount(
  order: Pick<OrderDetail, 'status' | 'remakeCharge'>,
) {
  if (!order.remakeCharge.pending || ENDED_STATUSES.has(order.status)) {
    return null;
  }
  const due = remakeAmountDue(order);
  return due > 0 ? due : null;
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
  return !orderPaymentSucceeded(payments);
}

/** 결제 내역에 성공한 주문 대금 결제가 있다. 상세가 UNPAID로 남아 있어도 결제 기록이 더 새롭다 */
export function orderPaymentSucceeded(payments: AsyncResource<OrderPayment[]>) {
  return (
    payments.status === 'ready' &&
    payments.data.some(
      (payment) =>
        payment.kind === 'PAYMENT' &&
        payment.purpose === 'ORDER' &&
        payment.status === 'SUCCEEDED',
    )
  );
}

/**
 * 숫자만 받은 연락처 → 읽기 쉬운 꼴. '01012345678' → '010-1234-5678', '0212345678' → '02-1234-5678'.
 * 모르는 꼴이면 받은 그대로 둔다(잘못 끊어 보이는 것보다 낫다)
 */
export function phoneText(phone: string) {
  const mobile = /^(01\d)(\d{3,4})(\d{4})$/.exec(phone);
  if (mobile) return `${mobile[1]}-${mobile[2]}-${mobile[3]}`;
  const seoul = /^(02)(\d{3,4})(\d{4})$/.exec(phone);
  if (seoul) return `${seoul[1]}-${seoul[2]}-${seoul[3]}`;
  const area = /^(0\d{2})(\d{3,4})(\d{4})$/.exec(phone);
  if (area) return `${area[1]}-${area[2]}-${area[3]}`;
  return phone;
}

/** API 일시(UTC ISO) → 한국 날짜 '11월 2일 (월)'(고객 화면 날짜 꼴, lib/format-date.ts) */
function kstDateText(iso: string) {
  return formatDate(formatKstDate(iso));
}

/** 취소 · 반려된 주문의 돈 이야기. 결제 전이면 낼 돈이 없었다는 것, 결제했으면 환불이 어디까지 왔는지 */
function endedMoneyText(
  order: Pick<OrderDetail, 'paymentStatus' | 'chargeAmount'>,
) {
  const money = formatMoney(order.chargeAmount);
  switch (order.paymentStatus) {
    case 'REFUNDED':
      return `${money}을 환불했어요`;
    case 'REFUND_REQUESTED':
      return `${money}을 환불하고 있어요`;
    case 'PAID':
      return '환불을 준비하고 있어요';
    default:
      return '결제 전이라 낼 돈은 없어요';
  }
}

/**
 * 07 제목 아래 한 줄: 제목(지금 상황)이 말하지 않은 것 — 고객이 할 일, 언제 받는지, 돈이 어떻게 됐는지.
 * 결제 안내(askPayment)가 켜지면 입금이 유일한 할 일이라 기한 · 금액과 함께 그것만 말한다.
 * 기한이 지났으면(paymentOverdue) 그 사실을 말한다. 지나도 자동 취소는 없어 계좌는 그대로 보인다(OrderStatusSummary).
 * 재제작 추가 결제를 기다리면 그 금액을 입금하라고 말한다.
 * expectedDueDate는 주문 목록 응답의 예상 납기(KST 날짜, 상세 응답에는 없다). 못 받았으면 null이고 날짜 없이 말한다.
 * 예상 납기는 주문일 + 제작 기간이라 제작이 밀리면 오늘(KST)보다 앞설 수 있다. 지난 날짜는 약속처럼 보이지 않게
 * 날짜를 지우고 '예상보다 늦어지고 있어요'로 알린다(견적 검토의 예상 회신과 같은 말, docs/ui-rules.md 5.14)
 */
export function orderSummaryText(
  order: Pick<
    OrderDetail,
    | 'status'
    | 'paymentStatus'
    | 'chargeAmount'
    | 'statusOccurredAt'
    | 'remakeCharge'
    | 'paymentDueDate'
    | 'paymentOverdue'
  >,
  askPayment: boolean,
  expectedDueDate: string | null = null,
  today: string = formatKstDate(new Date().toISOString()),
  /** 재제작 추가 금액 입금을 말해도 되는지. 상세가 최신이 아니면 이미 낸 돈을 다시 내라고 하지 않게 false */
  askRemakePayment = true,
): string | null {
  if (askPayment) {
    const money = formatMoney(order.chargeAmount);
    if (order.paymentOverdue) return '입금 기한이 지났어요';
    return order.paymentDueDate
      ? `${formatDate(order.paymentDueDate)}까지 ${money}을 입금해주세요`
      : `${money}을 입금해주세요`;
  }
  const remakeDeposit = askRemakePayment ? remakeDepositAmount(order) : null;
  if (remakeDeposit !== null) {
    return `추가 금액 ${formatMoney(remakeDeposit)}을 입금해주세요`;
  }
  // 둘 다 'YYYY-MM-DD'라 글자 비교가 날짜 비교와 같다.
  // 'OO쯤 보내드려요'는 제목 아래에서 뺐다(QA 후속 2026-11-13). 예상 발송일은 주문 금액 카드의 '예상 발송' 줄이 말하고,
  // 여기서는 그 날이 지났을 때만 늦어진다고 알린다
  const late = expectedDueDate !== null && expectedDueDate < today;
  const due = late ? '예상보다 늦어지고 있어요' : null;
  switch (order.status) {
    case 'CANCELLED':
    case 'REJECTED':
      return endedMoneyText(order);
    case 'RECEIVED':
      if (order.paymentStatus === 'UNPAID') return null;
      return due || '곧 파일을 확인해요';
    case 'REVIEWING':
      return due || null;
    case 'QUEUED':
      return order.remakeCharge.pending
        ? '추가 결제가 확인되면 다시 만들어요'
        : due || null;
    case 'PRINTING':
      // printingStartedAt은 처음 출력한 때라 재제작 뒤에는 옛 날짜다. 지금 출력에 들어간 때는 statusOccurredAt
      return (
        due || `${kstDateText(order.statusOccurredAt)}에 출력을 시작했어요`
      );
    case 'COMPLETED':
      return '곧 보내드려요';
    case 'SHIPPED':
      return `${kstDateText(order.statusOccurredAt)}에 발송했어요`;
    default:
      return null;
  }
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
  const base = paymentBaseLabel(payment, audience);
  return payment.status === 'FAILED' ? `${base} 실패` : base;
}

function paymentBaseLabel(payment: OrderPayment, audience: StatusAudience) {
  const known = Object.hasOwn(PAYMENT_LABEL, payment.kind);
  const kind = known ? PAYMENT_LABEL[payment.kind] : null;
  if (kind && Object.hasOwn(kind, payment.purpose))
    return kind[payment.purpose];
  if (audience === 'operator') return `${payment.kind} ${payment.purpose}`;
  return known ? PAYMENT_KIND_LABEL[payment.kind] : '결제 기록';
}

/** 금액 앞 부호. 환불은 빼기 */
export function paymentAmountText(payment: OrderPayment) {
  const money = formatMoney(payment.amountKrw);
  return payment.kind === 'REFUND' ? `−${money}` : money;
}
