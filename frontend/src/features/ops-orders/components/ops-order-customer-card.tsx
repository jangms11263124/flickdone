import { useId, type ReactNode } from 'react';
import type { OrderDetail } from '@/features/orders/api/order-detail-api';

/**
 * 주문에 저장된 받는 분 이름과 연락처를 우선 표시한다.
 * 배송 정보가 없는 이전 주문은 고객 프로필을 사용하고, 이메일은 고객 계정에서 가져온다.
 */
export function OpsOrderCustomerCard({
  customer,
  shipping,
}: {
  customer: NonNullable<OrderDetail['customer']>;
  shipping: OrderDetail['shipping'];
}) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-4 rounded-card border border-border bg-card p-4"
    >
      <h2 id={titleId} className="text-title font-semibold">
        고객
      </h2>
      <dl className="grid gap-2 text-body">
        <Row label="이름">
          {shipping?.recipientName ?? customer.name ?? '미입력'}
        </Row>
        <Row label="이메일">
          <a
            href={`mailto:${customer.email}`}
            className="underline underline-offset-4 [overflow-wrap:anywhere]"
          >
            {customer.email}
          </a>
        </Row>
        <Row label="전화번호">
          {shipping?.phone ?? customer.phone ?? '미입력'}
        </Row>
      </dl>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3 text-right [&>dt]:text-left">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 tabular-nums [overflow-wrap:anywhere]">
        {children}
      </dd>
    </div>
  );
}
