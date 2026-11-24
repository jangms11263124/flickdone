import { useId, type ReactNode } from 'react';
import type { OrderDetail } from '@/features/orders/api/order-detail-api';
import { reviewFlagLabel } from '@/features/orders/utils/order-detail';
import { formatKstDateTime } from '@/lib/format';

/**
 * 검토 정보: 견적 번호(리비전), 검토 표시, DFM 경고 동의 시각, 제작 시작 · 출력 시작 시각.
 * 검토 시작 · 제작 대기 전환 버튼은 이 카드 위의 "주문 처리" 카드(ops-order-transition)에 있다.
 */
export function OpsOrderReviewCard({
  order,
}: Readonly<{ order: OrderDetail }>) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-4 rounded-card border border-border bg-card p-4"
    >
      <h2 id={titleId} className="text-title font-semibold">
        검토 정보
      </h2>
      <dl className="grid gap-2 text-body">
        <Row label="견적">
          <span className="font-mono">{order.quote.quoteNo}</span> · 리비전{' '}
          {order.quote.revisionNo}
        </Row>
        <Row label="DFM 경고 동의">
          {order.dfmWarnAcknowledgedAt
            ? formatKstDateTime(order.dfmWarnAcknowledgedAt)
            : '동의 없음'}
        </Row>
        <Row label="제작 대기 진입">
          {order.productionStartedAt
            ? formatKstDateTime(order.productionStartedAt)
            : '아직 없음'}
        </Row>
        <Row label="출력 시작">
          {order.printingStartedAt
            ? formatKstDateTime(order.printingStartedAt)
            : '아직 없음'}
        </Row>
      </dl>
      {order.reviewFlags.length > 0 && (
        <ul
          aria-label="검토 표시"
          className="grid gap-1 rounded-card bg-warning-bg px-3 py-2.5 text-label text-warning"
        >
          {order.reviewFlags.map((flag) => (
            <li key={flag}>{reviewFlagLabel(flag, 'operator')}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Row({
  label,
  children,
}: Readonly<{ label: string; children: ReactNode }>) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3 text-right [&>dt]:text-left">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 tabular-nums">{children}</dd>
    </div>
  );
}
