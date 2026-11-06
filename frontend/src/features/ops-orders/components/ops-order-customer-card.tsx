import { useId, type ReactNode } from 'react';
import type { OrderDetail } from '@/features/orders/api/order-detail-api';

/**
 * 주문한 고객 연락 정보. 직원 응답에만 있고(고객 응답에는 customer 키가 없다) 이름 · 전화번호는 미입력일 수 있다.
 * 이메일은 계정 필수 값이다 (docs/order-api-guide.md 4장)
 */
export function OpsOrderCustomerCard({
  customer,
}: {
  customer: NonNullable<OrderDetail['customer']>;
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
        <Row label="이름">{customer.name ?? '미입력'}</Row>
        <Row label="이메일">
          <a
            href={`mailto:${customer.email}`}
            className="underline underline-offset-4 [overflow-wrap:anywhere]"
          >
            {customer.email}
          </a>
        </Row>
        <Row label="전화번호">{customer.phone ?? '미입력'}</Row>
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
