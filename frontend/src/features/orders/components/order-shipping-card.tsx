import { useId } from 'react';
import type { OrderDetail } from '../api/order-detail-api';
import { phoneText } from '../utils/order-detail';

/**
 * 받는 곳: 05-3에서 입력한 받는 분 · 연락처 · 주소 · 배송 요청 (S15P31D110-287 shipping).
 * 출고 전에 주소를 다시 확인할 수 있게 07에 보인다. 주소는 이름표-값 줄보다 봉투에 적는 순서로 읽혀 한 덩어리로 둔다
 */
export function OrderShippingCard({
  shipping,
}: {
  shipping: NonNullable<OrderDetail['shipping']>;
}) {
  const titleId = useId();
  const name = shipping.recipientName.trim();
  const phone = shipping.phone.trim();
  const postalCode = shipping.postalCode.trim();
  const address = [shipping.address1, shipping.address2]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(' ');
  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-3 rounded-card border border-border bg-card p-4"
    >
      <h2 id={titleId} className="text-title font-semibold">
        받는 곳
      </h2>
      <div className="grid gap-1 text-body [overflow-wrap:anywhere]">
        {/* 빈 값은 구분자 · 이름표와 함께 뺀다('김오리 · ' · '연락처'만 읽히지 않게) */}
        {(name || phone) && (
          <p>
            {name}
            {name && phone && (
              <span aria-hidden="true" className="text-muted-foreground">
                {' · '}
              </span>
            )}
            {phone && (
              <>
                <span className="sr-only">
                  {name ? ', 연락처 ' : '연락처 '}
                </span>
                <span className="tabular-nums">{phoneText(phone)}</span>
              </>
            )}
          </p>
        )}
        {(postalCode || address) && (
          <p className="text-muted-foreground">
            {postalCode && (
              <>
                <span className="tabular-nums">({postalCode})</span>{' '}
              </>
            )}
            {address}
          </p>
        )}
      </div>
      {shipping.note && (
        <p className="border-t border-border pt-3 text-label text-muted-foreground [overflow-wrap:anywhere]">
          배송 요청 <span className="text-foreground">{shipping.note}</span>
        </p>
      )}
    </section>
  );
}
