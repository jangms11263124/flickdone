import {
  Check,
  Clock,
  Info,
  TriangleAlert,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { BadgeTone } from '@/components/ui/badge';
import type { ApiQuery, ApiResponse } from '@/shared/types/api';

/**
 * 견적·주문·결제·DFM 상태값을 화면 문구·배지 톤으로 바꾼다.
 * 운영 화면의 한글 이름(label)은 와이어프레임 v1.0(08 · 07 · 09). 고객 화면은 고객의 말(customerLabel)을 쓰고,
 * 주문은 목록 칩 · 진행 상황 단계 · 주문 상세 제목이 같은 낱말이다(customerOrderWords, docs/ui-rules.md 5.15).
 * 톤은 화면마다 다르다 (docs/screens.md 5장 27번)
 * - 고객 화면: 색은 할 일 · 곧 끝남 노랑(warning)과 문제 빨강(danger)에만 쓴다. 진행 중 plain · 끝남 muted. 아이콘 없음.
 *   tone은 뜻(진행 중 · 끝남)이고, 상자(바탕) 없이 글자로만 그린다(text): 진행 중 진한 글자 · 끝남 흐린 글자 · 할 일 노랑 · 문제 빨강.
 *   -326의 옅은 바탕 배지(진행 중 파랑 · 발송 초록 · 끝남 회색)는 색이 많고 버튼처럼 보여 뺐다 (2026-11-11 민석, S15P31D110-351)
 * - 운영자 화면: 완료 success · 검토·대기 warning(시계) · 반려·실패 danger. 많은 상태를 훑어봐야 해서 색으로 나눈다
 * 화면에서 상태 문구를 따로 만들지 말고 status-badge.tsx의 배지를 쓴다 (frontend/README.md 공통 컴포넌트)
 */
export type StatusDisplay = {
  label: string;
  tone: BadgeTone;
  /** 없으면 톤 기본 아이콘(Badge). 기다리는 상태는 시계, 고객 화면은 null(아이콘 없음) */
  icon?: LucideIcon | null;
  /** 고객 화면 상태: 바탕 · 안쪽 여백 없이 글자로만 그린다(노랑 · 빨강도 글자색만, S15P31D110-351) */
  text?: boolean;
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

/**
 * label은 운영 화면의 한글 이름(문장 속 '제작 대기(QUEUED)' · 필터), customerLabel은 고객 화면 이름(없으면 label).
 * tone · icon은 운영자 화면, customer는 고객 화면 톤(글자만)
 */
type StatusEntry = StatusDisplay & {
  customer: CustomerTone;
  customerLabel?: string;
};

const QUOTE_STATUS: Record<QuoteStatus, StatusEntry> = {
  DRAFT: { label: '작성 중', tone: 'neutral', customer: 'plain' },
  IN_REVIEW: {
    label: '검토 중',
    tone: 'warning',
    icon: Clock,
    customer: 'plain',
  },
  // 고객에게는 무엇이 왔는지보다 할 수 있는 일(주문)을 말한다 (S15P31D110-379)
  QUOTED: {
    label: '견적 도착',
    customerLabel: '주문 가능',
    tone: 'info',
    customer: 'plain',
  },
  ACCEPTED: {
    label: '주문됨',
    customerLabel: '주문 완료',
    tone: 'success',
    customer: 'muted',
  },
  // 고객에게 '반려'는 운영 말이라 무엇을 못 받는지 말한다
  REJECTED: {
    label: '반려',
    customerLabel: '견적 불가',
    tone: 'danger',
    customer: 'danger',
  },
  EXPIRED: { label: '만료', tone: 'neutral', customer: 'muted' },
};

// 고객 이름(customerLabel)은 진행 상황 단계 이름이기도 하다. 접수는 지난 단계로 '주문 접수', 지금 단계면 결제에 따라
// '입금 대기' · '입금 확인'(customerOrderWords)
const ORDER_STATUS: Record<OrderStatus, StatusEntry> = {
  RECEIVED: {
    label: '접수',
    customerLabel: '주문 접수',
    tone: 'neutral',
    customer: 'plain',
  },
  REVIEWING: {
    label: '확인 중',
    customerLabel: '파일 확인 중',
    tone: 'warning',
    icon: Clock,
    customer: 'plain',
  },
  QUEUED: {
    label: '제작 대기',
    customerLabel: '출력 대기',
    tone: 'neutral',
    customer: 'plain',
  },
  PRINTING: { label: '제작 중', tone: 'info', customer: 'plain' },
  COMPLETED: { label: '제작 완료', tone: 'success', customer: 'plain' },
  SHIPPED: {
    label: '출고',
    customerLabel: '발송 완료',
    tone: 'success',
    customer: 'muted',
  },
  CANCELLED: {
    label: '취소',
    customerLabel: '주문 취소',
    tone: 'neutral',
    customer: 'muted',
  },
  REJECTED: {
    label: '반려',
    customerLabel: '진행 불가',
    tone: 'danger',
    customer: 'danger',
  },
};

/** 고객 화면 주문 상태의 이름(목록 칩 · 진행 상황 지금 단계)과 같은 낱말로 쓴 주문 상세 제목 */
export type CustomerOrderWords = { label: string; headline: string | null };

const ORDER_HEADLINE: Record<OrderStatus, string> = {
  RECEIVED: '주문을 접수했어요',
  REVIEWING: '파일을 확인하고 있어요',
  QUEUED: '출력을 기다려요',
  PRINTING: '제작하고 있어요',
  COMPLETED: '제작을 마쳤어요',
  SHIPPED: '발송했어요',
  CANCELLED: '주문을 취소했어요',
  REJECTED: '주문을 진행할 수 없어요',
};
// 접수 단계는 고객에게 입금이 전부라 결제로 이름을 가른다. 결제 상태 '입금 대기'와 같은 말
const AWAITING_DEPOSIT: CustomerOrderWords = {
  label: '입금 대기',
  headline: '입금을 기다려요',
};
const DEPOSIT_CONFIRMED: CustomerOrderWords = {
  label: '입금 확인',
  headline: '입금을 확인했어요',
};
// 고객 귀책 재제작의 추가 청구를 기다리며 출력 대기에 멈춘 주문
const AWAITING_REMAKE_CHARGE: CustomerOrderWords = {
  label: '추가 결제 대기',
  headline: '추가 결제를 기다려요',
};

/** 견적 · 주문 상태 전체 (필터 선택지 등). 위 표에서 꺼내 명세에 상태가 늘면 표와 함께 맞춰진다 */
export const QUOTE_STATUSES = Object.keys(QUOTE_STATUS) as QuoteStatus[];
export const ORDER_STATUSES = Object.keys(ORDER_STATUS) as OrderStatus[];

// 고객이 결제할 차례(입금 대기 · 추가 결제 대기)만 노랑. 환불은 회사가 할 일이라 글자만.
// 결제는 계좌 입금뿐이라 고객에게는 '입금 대기'(주문 상세 제목 '입금을 기다려요'와 같은 말)
const PAYMENT_STATUS: Record<PaymentStatus, StatusEntry> = {
  UNPAID: {
    label: '결제 대기',
    customerLabel: AWAITING_DEPOSIT.label,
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
  label: AWAITING_REMAKE_CHARGE.label,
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
// 고객 화면 WARN 중 주문 동의가 필요 없는 것(ackRequired=false, 핀 없는 모델의 미세 피처 등). 잰 값이 아니라
// '제작 가능' · '통과'로 보이면 안 되고, 동의할 경고도 아니라 노랑 대신 흐린 글자로 둔다 (S15P31D110-368)
const CUSTOMER_DFM_NOTICE: StatusDisplay = {
  label: '안내',
  tone: 'muted',
  icon: null,
};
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
  return { label, tone: 'neutral', customer: 'plain' };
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
  { label: name, tone, icon, customer, customerLabel }: StatusEntry,
  code: string,
  audience: StatusAudience,
): StatusDisplay {
  if (audience === 'operator') {
    return icon === undefined
      ? { label: code, tone }
      : { label: code, tone, icon };
  }
  return {
    label: customerLabel ?? name,
    tone: customer,
    icon: null,
    text: true,
  };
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

/** 운영 화면 문장 · 필터의 한글 이름('제작 대기' 등). 고객 화면 이름은 orderStatusDisplay · customerOrderWords */
export function orderStatusName(status: OrderStatus): string {
  return display(ORDER_STATUS, status).label;
}

/** 운영 화면 필터의 결제 상태 한글 이름('결제 대기' 등) */
export function paymentStatusName(status: PaymentStatus): string {
  return display(PAYMENT_STATUS, status).label;
}

/**
 * 고객 주문 상태 사전 (S15P31D110-334): 목록 칩 · 진행 상황의 지금 단계 이름(label)과 주문 상세 제목(headline)이 같은 낱말이다.
 * 접수는 결제로 '입금 대기 · 입금을 기다려요'와 '입금 확인 · 입금을 확인했어요'로 가르고,
 * 추가 결제를 기다리는 재제작(출력 대기)은 '추가 결제 대기 · 추가 결제를 기다려요'.
 * 명세에 없는 상태는 이름이 '상태 확인 중'이고 제목은 null(화면이 이름을 제목으로 쓴다)
 */
export function customerOrderWords(
  status: OrderStatus,
  {
    paymentAwaited = false,
    remakePending = false,
  }: { paymentAwaited?: boolean; remakePending?: boolean } = {},
): CustomerOrderWords {
  if (!isKnown(ORDER_STATUS, status)) {
    return { label: unknownStatus().label, headline: null };
  }
  if (status === 'RECEIVED') {
    return paymentAwaited ? AWAITING_DEPOSIT : DEPOSIT_CONFIRMED;
  }
  if (status === 'QUEUED' && remakePending) return AWAITING_REMAKE_CHARGE;
  return {
    label: orderStatusDisplay(status).label,
    headline: ORDER_HEADLINE[status],
  };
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

/** 고객이 입금할 차례인 주문: 결제 전이고 아직 끝나지 않았다(목록 칩 '입금 대기') */
export function awaitsDeposit(
  status: OrderStatus,
  paymentStatus: PaymentStatus,
): boolean {
  return paymentStatus === 'UNPAID' && !ENDED_ORDER.has(status);
}

/**
 * 고객 목록(08 주문 탭)의 상태 한 칸. 주문 상태와 결제를 한 줄로 합쳐 색이 한 칸에만 나오게 한다 (docs/screens.md 5장 26번).
 * 진행 중인 주문이 아직 결제 전이면 '입금 대기'(노랑), 결제한 접수 주문은 '입금 확인'(주문 상세 제목과 같은 말, customerOrderWords).
 * 취소 · 반려는 환불이 있으면 '진행 불가 · 환불 대기'처럼 한 줄로 붙인다:
 * 반려는 늘 빨강, 취소는 환불을 기다리면 진행 중(진한 글자) · 끝났으면 흐린 글자. 그 밖은 주문 상태 그대로(결제는 이미 끝났다)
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
    };
  }
  if (awaitsDeposit(status, paymentStatus)) {
    return paymentStatusDisplay('UNPAID', { orderStatus: status });
  }
  const shown = orderStatusDisplay(status);
  return status === 'RECEIVED' && paymentStatus === 'PAID'
    ? { ...shown, label: DEPOSIT_CONFIRMED.label }
    : shown;
}

/**
 * 품목 DFM 판정 배지. 고객: 제작 가능 · 경고 n개 · 제작 어려움, 운영자: PASS · WARN n · FAIL.
 * warnCount는 WARN 규칙 수(dfm.checks 중 verdict가 WARN인 것).
 * noticeOnly는 WARN 규칙이 있고 모두 동의가 필요 없음(ackRequired=false, dfmNoticeOnly). 고객 화면은 '경고' 대신 '안내'.
 * verdict가 null이면 자동으로 판정하지 못해 운영자에게 넘어간 품목이라 고객 '운영자 확인', 운영자 '미판정'
 */
export function dfmVerdictDisplay(
  verdict: DfmVerdict | null,
  {
    audience = 'customer',
    warnCount = 0,
    noticeOnly = false,
  }: {
    audience?: StatusAudience;
    warnCount?: number;
    noticeOnly?: boolean;
  } = {},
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
  if (verdict === 'WARN' && noticeOnly) return CUSTOMER_DFM_NOTICE;
  const label = {
    PASS: '제작 가능',
    // 05-3 '확인할 경고 1개'처럼 개수를 센다
    WARN: warnCount > 0 ? `경고 ${warnCount}개` : '경고',
    FAIL: CUSTOMER_DFM_FAIL,
  }[verdict];
  return { label, tone: DFM_CUSTOMER_TONE[verdict], icon: null };
}

/**
 * 규칙 하나의 판정 (dfm.checks[].verdict). 고객: 통과 · 경고 · 안내 · 제작 어려움.
 * ackRequired가 false인 WARN은 고객 화면에서 '안내'. 모르면(기본) 동의가 필요한 경고로 본다
 */
export function dfmCheckDisplay(
  verdict: DfmVerdict,
  audience: StatusAudience = 'customer',
  ackRequired = true,
): StatusDisplay {
  if (!isKnown(DFM_TONE, verdict)) {
    return unknownDfm(verdict, audience);
  }
  if (audience === 'operator') {
    return { label: verdict, tone: DFM_TONE[verdict] };
  }
  if (verdict === 'WARN' && !ackRequired) return CUSTOMER_DFM_NOTICE;
  const label = { PASS: '통과', WARN: '경고', FAIL: CUSTOMER_DFM_FAIL }[
    verdict
  ];
  return { label, tone: DFM_CUSTOMER_TONE[verdict], icon: null };
}

/** 05 검사 목록만 색 바탕과 아이콘을 쓴다(docs/ui-rules.md 4.6). 다른 고객·운영 배지와 구분한다 */
const DFM_CHECKLIST_LOOK = {
  PASS: { tone: 'success', icon: Check },
  NOTICE: { tone: 'info', icon: Info },
  WARN: { tone: 'warning', icon: TriangleAlert },
  FAIL: { tone: 'danger', icon: X },
} satisfies Record<string, Pick<StatusDisplay, 'tone' | 'icon'>>;

export function dfmChecklistDisplay(
  verdict: DfmVerdict,
  ackRequired = true,
): StatusDisplay {
  const shown = dfmCheckDisplay(verdict, 'customer', ackRequired);
  // 미등록 값(객체 기본 속성 이름 포함)은 공통 대체 문구·톤을 유지한다
  if (!isKnown(DFM_TONE, verdict)) return shown;
  const key = verdict === 'WARN' && !ackRequired ? 'NOTICE' : verdict;
  return { ...shown, ...DFM_CHECKLIST_LOOK[key] };
}
