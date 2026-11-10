import { Clock, type LucideIcon } from 'lucide-react';
import type { BadgeTone } from '@/components/ui/badge';
import type { ApiQuery, ApiResponse } from '@/shared/types/api';

/**
 * 견적·주문·결제·DFM 상태값을 화면 문구·배지 톤으로 바꾼다.
 * 문구는 와이어프레임 v1.0(08 · 07 · 09). 톤은 화면마다 다르다 (docs/screens.md 5장 27번)
 * - 고객 화면: 할 일 · 곧 끝남은 노랑(warning), 문제는 빨강(danger), 진행 중 plain · 끝남 muted. 아이콘 없음.
 *   tone은 뜻(진행 중 · 끝남)이고, 배지로 그릴 때는 pill 색의 옅은 바탕을 입힌다: 진행 중 파랑 · 끝남 회색 · 출고 초록.
 *   배지마다 바탕이 있어 반려만 튀지 않고, 휴대폰 제목 아래에서도 상태가 한 덩어리로 보인다 (S15P31D110-326)
 * - 운영자 화면: 완료 success · 검토·대기 warning(시계) · 반려·실패 danger. 많은 상태를 훑어봐야 해서 색으로 나눈다
 * 화면에서 상태 문구를 따로 만들지 말고 status-badge.tsx의 배지를 쓴다 (frontend/README.md 공통 컴포넌트)
 */
export type StatusDisplay = {
  label: string;
  tone: BadgeTone;
  /** 없으면 톤 기본 아이콘(Badge). 기다리는 상태는 시계, 고객 화면은 null(아이콘 없음) */
  icon?: LucideIcon | null;
  /**
   * 고객 화면 상태 배지의 바탕 색. tone이 글자만(plain · muted)인 상태를 배지로 그릴 때 쓴다.
   * tone은 그대로 두어 끝난 줄 흐리게(tone === 'muted') 같은 판단은 바뀌지 않는다
   */
  pill?: BadgeTone;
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

/** 고객 화면은 한글, 운영자 화면(09 · 10 등)은 상태 코드 그대로(IN_REVIEW · PAID · FAIL 등) */
export type StatusAudience = 'customer' | 'operator';

/** 고객 화면 톤: 진행 중 plain · 끝남 muted · 할 일 warning · 문제 danger (docs/screens.md 5장 27번) */
type CustomerTone = Extract<
  BadgeTone,
  'plain' | 'muted' | 'warning' | 'danger'
>;

/** tone · icon은 운영자 화면, customer는 고객 화면 톤, pill은 고객 배지 바탕(없으면 진행 중 파랑 · 끝남 회색) */
type StatusEntry = StatusDisplay & { customer: CustomerTone };

/** 고객 배지 바탕 기본값: 진행 중(plain) 파랑, 끝남(muted) 회색. 노랑 · 빨강은 톤에 이미 바탕이 있다 */
const CUSTOMER_PILL: Partial<Record<CustomerTone, BadgeTone>> = {
  plain: 'info',
  muted: 'neutral',
};

const QUOTE_STATUS: Record<QuoteStatus, StatusEntry> = {
  DRAFT: { label: '작성 중', tone: 'neutral', customer: 'plain' },
  IN_REVIEW: {
    label: '검토 중',
    tone: 'warning',
    icon: Clock,
    customer: 'plain',
  },
  QUOTED: { label: '견적 도착', tone: 'info', customer: 'plain' },
  ACCEPTED: { label: '주문됨', tone: 'success', customer: 'muted' },
  REJECTED: { label: '반려', tone: 'danger', customer: 'danger' },
  EXPIRED: { label: '만료', tone: 'neutral', customer: 'muted' },
};

const ORDER_STATUS: Record<OrderStatus, StatusEntry> = {
  RECEIVED: { label: '접수', tone: 'neutral', customer: 'plain' },
  REVIEWING: {
    label: '확인 중',
    tone: 'warning',
    icon: Clock,
    customer: 'plain',
  },
  QUEUED: { label: '제작 대기', tone: 'neutral', customer: 'plain' },
  PRINTING: { label: '제작 중', tone: 'info', customer: 'plain' },
  COMPLETED: { label: '제작 완료', tone: 'success', customer: 'plain' },
  // 끝났지만 잘된 끝이라 07 제목 점처럼 초록
  SHIPPED: {
    label: '출고',
    tone: 'success',
    customer: 'muted',
    pill: 'success',
  },
  CANCELLED: { label: '취소', tone: 'neutral', customer: 'muted' },
  REJECTED: { label: '반려', tone: 'danger', customer: 'danger' },
};

/** 견적 · 주문 상태 전체 (필터 선택지 등). 위 표에서 꺼내 명세에 상태가 늘면 표와 함께 맞춰진다 */
export const QUOTE_STATUSES = Object.keys(QUOTE_STATUS) as QuoteStatus[];
export const ORDER_STATUSES = Object.keys(ORDER_STATUS) as OrderStatus[];

// 고객이 결제할 차례(결제 대기 · 추가 결제 대기)만 노랑. 환불은 회사가 할 일이라 글자만
const PAYMENT_STATUS: Record<PaymentStatus, StatusEntry> = {
  UNPAID: {
    label: '결제 대기',
    tone: 'warning',
    icon: Clock,
    customer: 'warning',
  },
  PAID: { label: '결제 완료', tone: 'success', customer: 'muted' },
  REFUND_REQUESTED: {
    label: '환불 대기',
    tone: 'warning',
    icon: Clock,
    customer: 'plain',
  },
  REFUNDED: { label: '환불 완료', tone: 'neutral', customer: 'muted' },
};
// 결제 전에 취소·반려된 주문은 더 받을 돈이 없다. 기다림(시계)으로 보이지 않는다
const PAYMENT_NONE: StatusEntry = {
  label: '결제 없음',
  tone: 'neutral',
  customer: 'muted',
};
const ENDED_ORDER = new Set<string>(['CANCELLED', 'REJECTED']);
// 고객 귀책 재제작 청구를 아직 받지 못함 (GET /orders/{orderNo}의 remakeCharge.pending)
const REMAKE_CHARGE_PENDING: StatusEntry = {
  label: '추가 결제 대기',
  tone: 'warning',
  icon: Clock,
  customer: 'warning',
};

// FAIL은 검토(06)에서 보강 후 만들 수도 있어 '불가'로 단정하지 않는다
const DFM_TONE: Record<DfmVerdict, BadgeTone> = {
  PASS: 'success',
  WARN: 'warning',
  FAIL: 'danger',
};
// 고객 화면은 확인할 것(경고)과 문제(제작 어려움)만 색을 쓴다
const DFM_CUSTOMER_TONE: Record<DfmVerdict, CustomerTone> = {
  PASS: 'plain',
  WARN: 'warning',
  FAIL: 'danger',
};
const CUSTOMER_DFM_FAIL = '제작 어려움';
// 판정 null: 자동으로 계산하지 못해 운영자에게 넘어간 품목 (와이어프레임 14 '가격을 못 낸 품목')
const DFM_UNJUDGED: Record<StatusAudience, StatusDisplay> = {
  customer: { label: '운영자 확인', tone: 'plain', icon: null },
  operator: { label: '미판정', tone: 'neutral' },
};

// 명세에 없는 DFM 판정. 고객 화면은 판정이 없는 품목처럼 '운영자 확인'(글자만), 운영자 화면은 코드 그대로
function unknownDfm(code: string, audience: StatusAudience): StatusDisplay {
  return audience === 'operator'
    ? { label: code, tone: 'neutral' }
    : DFM_UNJUDGED.customer;
}

// 명세에 없는 값이 와도 화면이 깨지지 않게 한다. 운영자 화면은 코드 그대로(forAudience),
// 고객 화면은 읽을 수 없는 코드(ORDERED 등) 대신 대체 문구로 보인다. '확인 중'은 주문 REVIEWING과 겹쳐 쓰지 않는다
function unknownStatus(label = '상태 확인 중'): StatusEntry {
  return { label, tone: 'neutral', customer: 'plain', pill: 'neutral' };
}

// 'constructor' 같은 객체 기본 속성 이름을 상태값으로 잘못 찾지 않게 자기 키만 본다
function isKnown<K extends string>(
  map: Record<K, unknown>,
  key: string,
): key is K {
  return Object.hasOwn(map, key);
}

function display<K extends string>(
  map: Record<K, StatusEntry>,
  status: K,
): StatusEntry {
  return isKnown(map, status) ? map[status] : unknownStatus();
}

// 운영자 화면은 상태 코드와 운영자 톤 · 아이콘, 고객 화면은 한글과 고객 톤(아이콘 없음, 5장 19번)
function forAudience(
  { label, tone, icon, customer, pill }: StatusEntry,
  code: string,
  audience: StatusAudience,
): StatusDisplay {
  if (audience === 'operator') {
    return icon === undefined
      ? { label: code, tone }
      : { label: code, tone, icon };
  }
  const background = pill ?? CUSTOMER_PILL[customer];
  return background
    ? { label, tone: customer, icon: null, pill: background }
    : { label, tone: customer, icon: null };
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
 * 고객 목록(08 주문 탭)의 상태 한 칸. 주문 상태와 결제를 한 줄로 합쳐 색이 한 칸에만 나오게 한다 (docs/screens.md 5장 26번).
 * 진행 중인 주문이 아직 결제 전이면 '결제 대기'(노랑). 취소 · 반려는 환불이 있으면 '반려 · 환불 대기'처럼 한 줄로 붙인다:
 * 반려는 늘 빨강, 취소는 환불을 기다리면 글자만 · 끝났으면 흐린 글자. 그 밖은 주문 상태 그대로(결제는 이미 끝났다)
 */
export function orderProgressDisplay(
  status: OrderStatus,
  paymentStatus: PaymentStatus,
): StatusDisplay {
  if (ENDED_ORDER.has(status)) {
    const shown = orderStatusDisplay(status);
    if (paymentStatus !== 'REFUND_REQUESTED' && paymentStatus !== 'REFUNDED') {
      return shown;
    }
    const refund = paymentStatusDisplay(paymentStatus).label;
    const refundWaiting = paymentStatus === 'REFUND_REQUESTED';
    const cancelWaiting = status === 'CANCELLED' && refundWaiting;
    return {
      ...shown,
      label: `${shown.label} · ${refund}`,
      tone: cancelWaiting ? 'plain' : shown.tone,
      ...(shown.pill && { pill: cancelWaiting ? 'info' : shown.pill }),
    };
  }
  if (paymentStatus === 'UNPAID') {
    return paymentStatusDisplay('UNPAID', { orderStatus: status });
  }
  return orderStatusDisplay(status);
}

/**
 * 품목 DFM 판정 배지. 고객: 제작 가능 · 경고 n개 · 제작 어려움, 운영자: PASS · WARN n · FAIL.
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
  if (!isKnown(DFM_TONE, verdict)) {
    return unknownDfm(verdict, audience);
  }
  if (audience === 'operator') {
    const count = warnCount > 0 ? ` ${warnCount}` : '';
    return {
      label: verdict === 'WARN' ? `WARN${count}` : verdict,
      tone: DFM_TONE[verdict],
    };
  }
  const label = {
    PASS: '제작 가능',
    // 05-3 '확인할 경고 1개'처럼 개수를 센다
    WARN: warnCount > 0 ? `경고 ${warnCount}개` : '경고',
    FAIL: CUSTOMER_DFM_FAIL,
  }[verdict];
  return { label, tone: DFM_CUSTOMER_TONE[verdict], icon: null };
}

/** 규칙 하나의 판정 (dfm.checks[].verdict). 고객: 통과 · 경고 · 제작 어려움 */
export function dfmCheckDisplay(
  verdict: DfmVerdict,
  audience: StatusAudience = 'customer',
): StatusDisplay {
  if (!isKnown(DFM_TONE, verdict)) {
    return unknownDfm(verdict, audience);
  }
  if (audience === 'operator') {
    return { label: verdict, tone: DFM_TONE[verdict] };
  }
  const label = { PASS: '통과', WARN: '경고', FAIL: CUSTOMER_DFM_FAIL }[
    verdict
  ];
  return { label, tone: DFM_CUSTOMER_TONE[verdict], icon: null };
}
