import * as React from 'react';
import { Badge } from '@/components/ui/badge';
import {
  dfmCheckDisplay,
  dfmVerdictDisplay,
  orderStatusDisplay,
  paymentStatusDisplay,
  quoteStatusDisplay,
  type DfmAudience,
  type DfmVerdict,
  type OrderStatus,
  type PaymentStatus,
  type QuoteStatus,
  type StatusDisplay,
} from './status-display';

type BadgeProps = Omit<
  React.ComponentProps<typeof Badge>,
  'tone' | 'icon' | 'children'
>;

function DisplayBadge({
  display,
  ...props
}: BadgeProps & { display: StatusDisplay }) {
  return (
    <Badge tone={display.tone} icon={display.icon} {...props}>
      {display.label}
    </Badge>
  );
}

function QuoteStatusBadge({
  status,
  ...props
}: BadgeProps & { status: QuoteStatus }) {
  return (
    <DisplayBadge
      display={quoteStatusDisplay(status)}
      data-status={status}
      {...props}
    />
  );
}

function OrderStatusBadge({
  status,
  ...props
}: BadgeProps & { status: OrderStatus }) {
  return (
    <DisplayBadge
      display={orderStatusDisplay(status)}
      data-status={status}
      {...props}
    />
  );
}

function PaymentStatusBadge({
  status,
  ...props
}: BadgeProps & { status: PaymentStatus }) {
  return (
    <DisplayBadge
      display={paymentStatusDisplay(status)}
      data-status={status}
      {...props}
    />
  );
}

type DfmBadgeProps = BadgeProps & {
  verdict: DfmVerdict | null;
  /** 기본 customer(한글). 운영자 화면은 operator */
  audience?: DfmAudience;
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
}: BadgeProps & { verdict: DfmVerdict; audience?: DfmAudience }) {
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
  OrderStatusBadge,
  PaymentStatusBadge,
  QuoteStatusBadge,
};
