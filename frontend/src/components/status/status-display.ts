import { Clock, type LucideIcon } from 'lucide-react';
import type { BadgeTone } from '@/components/ui/badge';
import type { ApiQuery, ApiResponse } from '@/shared/types/api';

/**
 * 견적·주문·결제·DFM 상태값을 화면 문구·배지 톤으로 바꾼다.
 * 문구는 와이어프레임 v1.0(08 · 07 · 09), 톤은 완료 success · 검토·대기 warning · 반려·실패 danger.
 * 화면에서 상태 문구를 따로 만들지 말고 status-badge.tsx의 배지를 쓴다 (frontend/README.md 공통 컴포넌트)
 */
export type StatusDisplay = {
  label: string;
  tone: BadgeTone;
  /** 없으면 톤 기본 아이콘(Badge). 기다리는 상태는 시계 */
  icon?: LucideIcon | null;
};

export type QuoteStatus = NonNullable<ApiQuery<'/quotes', 'get'>['status']>;
export type OrderStatus = Exclude<
  NonNullable<ApiQuery<'/orders', 'get'>['status']>,
  'ALL'
>;
export type PaymentStatus = NonNullable<
  ApiQuery<'/orders', 'get'>['paymentStatus']
>;
type QuoteDetail = Extract<
  ApiResponse<'/quotes/{quoteNo}', 'get'>,
  { revisionNo: number }
>;
export type DfmVerdict =
  QuoteDetail['items'][number]['dfm']['checks'][number]['verdict'];

/**
 * 고객 화면은 한글, 운영자 화면(09 · 10 등)은 상태 코드 그대로(IN_REVIEW · PAID · FAIL 등).
 * 톤은 둘이 같다 (docs/screens.md 5장 4번)
 */
export type StatusAudience = 'customer' | 'operator';

const QUOTE_STATUS: Record<QuoteStatus, StatusDisplay> = {
  DRAFT: { label: '작성 중', tone: 'neutral' },
  IN_REVIEW: { label: '검토 중', tone: 'warning', icon: Clock },
  QUOTED: { label: '견적 도착', tone: 'info' },
  ACCEPTED: { label: '주문됨', tone: 'success' },
  REJECTED: { label: '반려', tone: 'danger' },
  EXPIRED: { label: '만료', tone: 'neutral' },
};

const ORDER_STATUS: Record<OrderStatus, StatusDisplay> = {
  RECEIVED: { label: '접수', tone: 'neutral' },
  REVIEWING: { label: '결제 · 파일 확인', tone: 'warning', icon: Clock },
  QUEUED: { label: '제작 대기', tone: 'neutral' },
  PRINTING: { label: '제작 중', tone: 'info' },
  COMPLETED: { label: '제작 완료', tone: 'success' },
  SHIPPED: { label: '출고', tone: 'success' },
  CANCELLED: { label: '취소', tone: 'neutral' },
  REJECTED: { label: '반려', tone: 'danger' },
};

const PAYMENT_STATUS: Record<PaymentStatus, StatusDisplay> = {
  UNPAID: { label: '결제 미확인', tone: 'warning', icon: Clock },
  PAID: { label: '결제 완료', tone: 'success' },
  REFUND_REQUESTED: { label: '환불 대기', tone: 'warning', icon: Clock },
  REFUNDED: { label: '환불 완료', tone: 'neutral' },
};
// 결제 전에 취소·반려된 주문은 더 받을 돈이 없다. 기다림(시계)으로 보이지 않는다
const PAYMENT_NONE: StatusDisplay = { label: '결제 없음', tone: 'neutral' };
const ENDED_ORDER = new Set<string>(['CANCELLED', 'REJECTED']);
// 고객 귀책 재제작 청구를 아직 받지 못함 (GET /orders/{orderNo}의 remakeCharge.pending)
const REMAKE_CHARGE_PENDING: StatusDisplay = {
  label: '추가 결제 대기',
  tone: 'warning',
  icon: Clock,
};

// FAIL은 검토(06)에서 보강 후 만들 수도 있어 '불가'로 단정하지 않는다
const DFM_TONE: Record<DfmVerdict, BadgeTone> = {
  PASS: 'success',
  WARN: 'warning',
  FAIL: 'danger',
};
const CUSTOMER_DFM_FAIL = '제작 어려움';
// 판정 null: 자동으로 계산하지 못해 운영자에게 넘어간 품목 (와이어프레임 14 '가격을 못 낸 품목')
const DFM_UNJUDGED: Record<StatusAudience, StatusDisplay> = {
  customer: { label: '운영자 확인', tone: 'neutral' },
  operator: { label: '미판정', tone: 'neutral' },
};

// 명세에 없는 값이 와도 화면이 깨지지 않게 코드 그대로 보인다
function unknownStatus(status: string): StatusDisplay {
  return { label: status, tone: 'neutral' };
}

// 'constructor' 같은 객체 기본 속성 이름을 상태값으로 잘못 찾지 않게 자기 키만 본다
function isKnown<K extends string>(
  map: Record<K, unknown>,
  key: string,
): key is K {
  return Object.hasOwn(map, key);
}

function display<K extends string>(
  map: Record<K, StatusDisplay>,
  status: K,
): StatusDisplay {
  return isKnown(map, status) ? map[status] : unknownStatus(status);
}

// 운영자 화면은 톤·아이콘은 그대로 두고 문구만 상태 코드로 바꾼다
function forAudience(
  shown: StatusDisplay,
  code: string,
  audience: StatusAudience,
): StatusDisplay {
  return audience === 'operator' ? { ...shown, label: code } : shown;
}

export function quoteStatusDisplay(
  status: QuoteStatus,
  audience: StatusAudience = 'customer',
): StatusDisplay {
  return forAudience(display(QUOTE_STATUS, status), status, audience);
}

export function orderStatusDisplay(
  status: OrderStatus,
  audience: StatusAudience = 'customer',
): StatusDisplay {
  return forAudience(display(ORDER_STATUS, status), status, audience);
}

export type PaymentContext = {
  audience?: StatusAudience;
  /** 주문 상태. 취소·반려된 주문의 UNPAID는 '결제 없음'으로 보인다 */
  orderStatus?: OrderStatus;
  /** remakeCharge.pending. true면 PAID여도 '추가 결제 대기' */
  remakePending?: boolean;
};

/** 결제 상태는 주문 상태와 함께 본다. 목록(GET /orders)처럼 remakeCharge가 없으면 remakePending은 생략한다 */
export function paymentStatusDisplay(
  status: PaymentStatus,
  {
    audience = 'customer',
    orderStatus,
    remakePending = false,
  }: PaymentContext = {},
): StatusDisplay {
  let shown = display(PAYMENT_STATUS, status);
  if (status === 'UNPAID' && orderStatus && ENDED_ORDER.has(orderStatus)) {
    shown = PAYMENT_NONE;
  } else if (status === 'PAID' && remakePending) {
    shown = REMAKE_CHARGE_PENDING;
  }
  return forAudience(shown, status, audience);
}

/**
 * 품목 DFM 판정 배지. 고객: 제작 가능 · 경고 n · 제작 어려움, 운영자: PASS · WARN n · FAIL.
 * warnCount는 WARN 규칙 수(dfm.checks 중 verdict가 WARN인 것).
 * verdict가 null이면 자동으로 판정하지 못해 운영자에게 넘어간 품목이라 고객 '운영자 확인', 운영자 '미판정'
 */
export function dfmVerdictDisplay(
  verdict: DfmVerdict | null,
  {
    audience = 'customer',
    warnCount = 0,
  }: { audience?: StatusAudience; warnCount?: number } = {},
): StatusDisplay {
  if (verdict === null) return DFM_UNJUDGED[audience];
  if (!isKnown(DFM_TONE, verdict)) return unknownStatus(verdict);
  const tone = DFM_TONE[verdict];
  const count = warnCount > 0 ? ` ${warnCount}` : '';

  if (audience === 'operator') {
    return { label: verdict === 'WARN' ? `WARN${count}` : verdict, tone };
  }
  const label = {
    PASS: '제작 가능',
    WARN: `경고${count}`,
    FAIL: CUSTOMER_DFM_FAIL,
  }[verdict];
  return { label, tone };
}

/** 규칙 하나의 판정 (dfm.checks[].verdict). 고객: 통과 · 경고 · 제작 어려움 */
export function dfmCheckDisplay(
  verdict: DfmVerdict,
  audience: StatusAudience = 'customer',
): StatusDisplay {
  if (!isKnown(DFM_TONE, verdict)) return unknownStatus(verdict);
  const tone = DFM_TONE[verdict];
  if (audience === 'operator') return { label: verdict, tone };
  const label = { PASS: '통과', WARN: '경고', FAIL: CUSTOMER_DFM_FAIL }[
    verdict
  ];
  return { label, tone };
}
