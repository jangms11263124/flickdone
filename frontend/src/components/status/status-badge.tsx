import * as React from 'react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import {
  dfmCheckDisplay,
  dfmChecklistDisplay,
  dfmVerdictDisplay,
  orderProgressDisplay,
  orderStatusDisplay,
  paymentStatusDisplay,
  quoteStatusDisplay,
  type DfmVerdict,
  type OrderStatus,
  type PaymentContext,
  type PaymentStatus,
  type QuoteStatus,
  type StatusAudience,
  type StatusDisplay,
} from './status-display';

/** icon={null}이면 아이콘 없이 글자만 (고객 견적 화면, docs/screens.md 5장 19번) */
type BadgeProps = Omit<React.ComponentProps<typeof Badge>, 'tone' | 'children'>;

type AudienceProps = {
  /** 기본 customer(한글). 운영자 화면은 operator(상태 코드 그대로) */
  audience?: StatusAudience;
};

/**
 * 고객 화면 상태(text)는 바탕 · 안쪽 여백 없이 글자로만 그린다. 할 일 노랑 · 문제 빨강도 글자색만 남는다 (S15P31D110-351).
 * data-tone은 뜻(plain · muted · warning · danger)을 그대로 남긴다
 */
function DisplayBadge({
  display,
  className,
  ...props
}: BadgeProps & { display: StatusDisplay }) {
  return (
    <Badge
      tone={display.tone}
      icon={display.icon}
      className={cn(display.text && 'bg-transparent px-0 py-0', className)}
      {...props}
    >
      {display.label}
    </Badge>
  );
}

function QuoteStatusBadge({
  status,
  audience,
  ...props
}: BadgeProps & AudienceProps & { status: QuoteStatus }) {
  return (
    <DisplayBadge
      display={quoteStatusDisplay(status, audience)}
      data-status={status}
      {...props}
    />
  );
}

function OrderStatusBadge({
  status,
  audience,
  ...props
}: BadgeProps & AudienceProps & { status: OrderStatus }) {
  return (
    <DisplayBadge
      display={orderStatusDisplay(status, audience)}
      data-status={status}
      {...props}
    />
  );
}

/** 결제 상태. 주문 상태(orderStatus)와 재제작 추가 청구(remakePending)를 함께 받는다 */
function PaymentStatusBadge({
  status,
  audience,
  orderStatus,
  remakePending,
  ...props
}: BadgeProps & PaymentContext & { status: PaymentStatus }) {
  return (
    <DisplayBadge
      display={paymentStatusDisplay(status, {
        audience,
        orderStatus,
        remakePending,
      })}
      data-status={status}
      {...props}
    />
  );
}

/** 고객 목록(08 주문 탭)의 상태 한 칸: 주문 상태 + 결제를 한 줄로 (orderProgressDisplay) */
function OrderProgressStatus({
  status,
  paymentStatus,
  ...props
}: BadgeProps & { status: OrderStatus; paymentStatus: PaymentStatus }) {
  return (
    <DisplayBadge
      display={orderProgressDisplay(status, paymentStatus)}
      data-status={status}
      {...props}
    />
  );
}

type DfmBadgeProps = BadgeProps &
  AudienceProps & {
    verdict: DfmVerdict | null;
    /** WARN 규칙 수. 주면 '경고 3'처럼 붙인다 */
    warnCount?: number;
    /** WARN 규칙이 모두 동의가 필요 없음(dfmNoticeOnly). 고객 화면은 '경고' 대신 '안내' */
    noticeOnly?: boolean;
  };

/** 품목 DFM 판정 */
function DfmBadge({
  verdict,
  audience,
  warnCount,
  noticeOnly,
  ...props
}: DfmBadgeProps) {
  return (
    <DisplayBadge
      display={dfmVerdictDisplay(verdict, { audience, warnCount, noticeOnly })}
      data-status={verdict ?? undefined}
      {...props}
    />
  );
}

/** DFM 규칙 하나의 판정. ackRequired가 false인 WARN은 고객 화면에서 '안내' */
function DfmCheckBadge({
  verdict,
  audience = 'customer',
  ackRequired,
  appearance = 'default',
  ...props
}: BadgeProps &
  AudienceProps & {
    verdict: DfmVerdict;
    ackRequired?: boolean;
    /** 05 검사 목록의 색 바탕·아이콘만 명시적으로 사용한다. 운영 화면은 기존 표시를 유지한다 */
    appearance?: 'default' | 'checklist';
  }) {
  const display =
    appearance === 'checklist' && audience === 'customer'
      ? dfmChecklistDisplay(verdict, ackRequired)
      : dfmCheckDisplay(verdict, audience, ackRequired);
  return <DisplayBadge display={display} data-status={verdict} {...props} />;
}

export {
  DfmBadge,
  DfmCheckBadge,
  OrderProgressStatus,
  OrderStatusBadge,
  PaymentStatusBadge,
  QuoteStatusBadge,
};
