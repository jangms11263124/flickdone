import { useId } from 'react';
import { Money } from '@/components/ui/amount';
import { formatMonthDay } from '@/lib/format';
import type { OrderDetail } from '../api/order-detail-api';
import { expectedDueText, vatPercent } from '../utils/order-detail';
import { OrderPdfDownload } from './order-pdf-download';

export const AMOUNT_ROW =
  'flex min-w-0 items-baseline justify-between gap-3 text-right [&>dt]:text-left';

/**
 * 주문 금액과 납기. 금액은 주문할 때 견적에서 복사한 값이라 다시 계산하지 않고 응답 그대로 보인다.
 * 공급가(부가세 별도) · 부가세 · 청구 금액 순이고, 결제할 금액은 청구 금액이다 (docs/order-api-guide.md 4장).
 * 맨 아래에 주문서 PDF 받기를 둔다. 운영자 주문 상세도 이 카드를 써서 같은 버튼이 나온다
 */
export function OrderAmountCard({ order }: { order: OrderDetail }) {
  const titleId = useId();
  const expected = expectedDueText(order);
  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-4 rounded-card border border-border bg-card p-4"
    >
      <h2 id={titleId} className="text-title font-semibold">
        주문 금액
      </h2>
      <dl className="grid gap-2 text-body">
        <div className={AMOUNT_ROW}>
          <dt className="text-muted-foreground">공급가 (부가세 별도)</dt>
          <dd>
            <Money amount={order.total} />
          </dd>
        </div>
        <div className={AMOUNT_ROW}>
          <dt className="text-muted-foreground">
            부가세 ({vatPercent(order.vatRate)})
          </dt>
          <dd>
            <Money amount={order.vat} />
          </dd>
        </div>
        <div className={`${AMOUNT_ROW} mt-1 border-t border-border pt-3`}>
          <dt className="text-title">청구 금액</dt>
          <dd>
            <Money amount={order.chargeAmount} className="text-price" />
          </dd>
        </div>
      </dl>
      <dl className="grid gap-2 border-t border-border pt-3 text-body">
        <div className={AMOUNT_ROW}>
          <dt className="text-muted-foreground">희망 납기</dt>
          <dd className="tabular-nums">
            {order.requestedDueDate
              ? formatMonthDay(order.requestedDueDate)
              : '미입력'}
          </dd>
        </div>
        {expected && (
          <div className={AMOUNT_ROW}>
            <dt className="text-muted-foreground">
              {order.remakeCharge.dueDate ? '재제작 예상 납기' : '예상 납기'}
            </dt>
            <dd className="tabular-nums">{expected}</dd>
          </div>
        )}
      </dl>
      <OrderPdfDownload orderNo={order.orderNo} />
    </section>
  );
}
