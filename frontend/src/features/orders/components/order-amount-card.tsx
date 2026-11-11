import { useId } from 'react';
import type { StatusAudience } from '@/components/status/status-display';
import { Money } from '@/components/ui/amount';
import {
  AMOUNT_ROW,
  AmountBreakdown,
  TotalAmountRow,
} from '@/features/quotes/components/amount-rows';
import { formatBusinessDays } from '@/lib/format-date';
import type { OrderDetail } from '../api/order-detail-api';
import {
  expectedDueText,
  orderDateText,
  vatPercent,
} from '../utils/order-detail';
import { OrderPdfDownload } from './order-pdf-download';

/**
 * 납기 줄의 이름과 값. 고객 응답에는 주문 전체의 예상 납기 날짜가 없어 재제작 납기가 없으면 제작 기간만 있다.
 * 고객 화면은 날짜가 아닌 기간을 '예상 납기'라고 부르지 않고 '제작 기간 · 6영업일'로 적는다. 운영자 화면(10)은 그대로
 */
function dueRow(order: OrderDetail, audience: StatusAudience) {
  if (order.remakeCharge.dueDate) {
    return {
      label: '재제작 예상 납기',
      value: orderDateText(order.remakeCharge.dueDate, audience),
    };
  }
  if (audience === 'customer' && order.leadTimeBusinessDays !== null) {
    return {
      label: '제작 기간',
      value: formatBusinessDays(order.leadTimeBusinessDays),
    };
  }
  const value = expectedDueText(order);
  return value ? { label: '예상 납기', value } : null;
}

// 재제작 카드(order-remake-card.tsx)도 이 줄을 쓴다. 견적서 · 주문 확정과 같은 줄이다
export { AMOUNT_ROW };

/**
 * 주문 금액과 납기. 금액은 주문할 때 견적에서 복사한 값이라 다시 계산하지 않고 응답 그대로 보인다.
 * 결제할 금액은 청구 금액이다 (docs/order-api-guide.md 4장).
 * - 고객(07): 견적서 · 주문 확정과 같게 청구 금액(부가세 포함)을 맨 위에 크게, 그 아래 '금액 구성' 접기
 *   (품목 금액 합계 → 부가세 전 금액 → 부가세, S15P31D110-333)
 * - 운영자(10): 공급가(부가세 별도) · 부가세 · 청구 금액 순 그대로
 * 맨 아래에 주문서 PDF 받기를 둔다. 운영자 주문 상세도 이 카드를 써서 같은 버튼이 나온다
 */
export function OrderAmountCard({
  order,
  audience = 'operator',
}: {
  order: OrderDetail;
  /** 운영자 화면(10)은 audience 없이 불러 기본이 운영자다. 07은 'customer'를 넘긴다 */
  audience?: StatusAudience;
}) {
  const titleId = useId();
  // 취소 · 반려된 주문은 더 낼 돈도 받을 물건도 없다. 고객 화면에서는 청구 금액을 크게 두지 않고 납기를 감춘다
  const ended =
    audience === 'customer' &&
    (order.status === 'CANCELLED' || order.status === 'REJECTED');
  // 이미 보낸 주문은 남은 제작 기간이 없다
  const shipped = audience === 'customer' && order.status === 'SHIPPED';
  const expected = ended || shipped ? null : dueRow(order, audience);
  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-4 rounded-card border border-border bg-card p-4"
    >
      <h2 id={titleId} className="text-title font-semibold">
        주문 금액
      </h2>
      {audience === 'customer' ? (
        <>
          <TotalAmountRow
            label="청구 금액"
            amount={order.chargeAmount}
            quiet={ended}
          />
          <AmountBreakdown
            itemsLabel={`품목 금액 합계 (${order.items.length}품목)`}
            itemsTotal={order.itemsTotal}
            total={order.total}
            vat={order.vat}
            vatLabel={`부가세 (${vatPercent(order.vatRate)})`}
          />
        </>
      ) : (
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
      )}
      <dl className="grid gap-2 border-t border-border pt-3 text-body">
        <div className={AMOUNT_ROW}>
          <dt className="text-muted-foreground">희망 납기</dt>
          <dd className="tabular-nums">
            {order.requestedDueDate
              ? orderDateText(order.requestedDueDate, audience)
              : '미입력'}
          </dd>
        </div>
        {expected && (
          <div className={AMOUNT_ROW}>
            <dt className="text-muted-foreground">{expected.label}</dt>
            <dd className="tabular-nums">{expected.value}</dd>
          </div>
        )}
      </dl>
      <OrderPdfDownload orderNo={order.orderNo} />
    </section>
  );
}
