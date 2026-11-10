import * as React from 'react';
import { Badge, badgeVariants } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import {
  dfmCheckDisplay,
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
 * 고객 화면은 글자만인 톤(진행 중 plain · 끝남 muted)에도 pill 색의 옅은 바탕을 입힌다 (S15P31D110-326).
 * data-tone은 뜻(plain · muted)을 그대로 남기고, 입힌 바탕은 data-pill에 남긴다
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
      data-pill={display.pill}
      className={cn(
        display.pill && badgeVariants({ tone: display.pill }),
        className,
      )}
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
  };

/** 품목 DFM 판정 */
function DfmBadge({ verdict, audience, warnCount, ...props }: DfmBadgeProps) {
  return (
    <DisplayBadge
      display={dfmVerdictDisplay(verdict, { audience, warnCount })}
      data-status={verdict ?? undefined}
      {...props}
    />
  );
}

/** DFM 규칙 하나의 판정 */
function DfmCheckBadge({
  verdict,
  audience,
  ...props
}: BadgeProps & AudienceProps & { verdict: DfmVerdict }) {
  return (
    <DisplayBadge
      display={dfmCheckDisplay(verdict, audience)}
      data-status={verdict}
      {...props}
    />
  );
}

export {
  DfmBadge,
  DfmCheckBadge,
  OrderProgressStatus,
  OrderStatusBadge,
  PaymentStatusBadge,
  QuoteStatusBadge,
};
