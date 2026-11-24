import { useId } from 'react';
import type { StatusAudience } from '@/components/status/status-display';
import { Money } from '@/components/ui/amount';
import type { OrderDetail } from '../api/order-detail-api';
import { orderDateText, remakeChargeTotal } from '../utils/order-detail';
import { AMOUNT_ROW } from './order-amount-card';

/**
 * 재제작. 주문이 제작 대기로 되돌아간 횟수와, 고객 귀책이면 추가 청구와 새 예상 납기.
 * 회사 귀책이면 추가 비용 · 납기 변경이 없어 횟수만 보인다. 추가 청구는 입금이 확인돼야 다시 제작을 시작한다 (docs/api.md 7장 되돌림)
 */
export function OrderRemakeCard({
  order,
  audience = 'customer',
}: Readonly<{
  order: OrderDetail;
  audience?: StatusAudience;
}>) {
  const titleId = useId();
  const { remakeCharge } = order;
  const charged = remakeCharge.totalKrw > 0;
  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-4 rounded-card border border-border bg-card p-4"
    >
      <h2 id={titleId} className="text-title font-semibold">
        재제작
      </h2>
      <dl className="grid gap-2 text-body">
        <div className={AMOUNT_ROW}>
          <dt className="text-muted-foreground">재제작 횟수</dt>
          <dd className="tabular-nums">{order.remakeCount}회</dd>
        </div>
        {charged && (
          <>
            <div className={AMOUNT_ROW}>
              <dt className="text-muted-foreground">
                {audience === 'operator'
                  ? '추가 청구 (공급가)'
                  : '추가 청구 (부가세 전)'}
              </dt>
              <dd>
                <Money amount={remakeCharge.totalKrw} />
              </dd>
            </div>
            <div className={AMOUNT_ROW}>
              <dt className="text-muted-foreground">부가세</dt>
              <dd>
                <Money amount={remakeCharge.vatKrw} />
              </dd>
            </div>
            <div className={`${AMOUNT_ROW} mt-1 border-t border-border pt-3`}>
              <dt>추가 청구 금액</dt>
              <dd className="font-semibold">
                <Money amount={remakeChargeTotal(order)} />
              </dd>
            </div>
            <div className={AMOUNT_ROW}>
              <dt className="text-muted-foreground">결제한 금액</dt>
              <dd>
                <Money amount={remakeCharge.paidKrw} />
              </dd>
            </div>
          </>
        )}
        {remakeCharge.dueDate && (
          <div className={AMOUNT_ROW}>
            <dt className="text-muted-foreground">새 예상 납기</dt>
            <dd className="tabular-nums">
              {orderDateText(remakeCharge.dueDate, audience)}
            </dd>
          </div>
        )}
      </dl>
      {/* 고객 화면은 입금할 금액 · 계좌를 제목 아래(OrderStatusSummary)에서 알려 여기서 되풀이하지 않는다 */}
      {remakeCharge.pending && audience === 'operator' && (
        <p className="rounded-card bg-warning-bg px-3 py-2.5 text-label text-warning">
          추가 결제 입금 확인을 기다리고 있어요
        </p>
      )}
    </section>
  );
}
