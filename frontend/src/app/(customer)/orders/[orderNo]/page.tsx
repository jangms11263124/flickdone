import type { Metadata } from 'next';
import { Suspense } from 'react';
import { OrderDetail } from '@/features/orders/components/order-detail';

export const metadata: Metadata = { title: '주문 상세' };

// 07 주문 상세 · 상태 추적 · 취소 (F3-02, F3-03, F3-05)
// 주문 상세 · 상태 이력 · 결제 내역은 실제 API로 읽는다(S15P31D110-58). 고객 취소는 S15P31D110-59에서 붙인다
// OrderDetail이 주소의 주문번호(useParams)를 읽어 Suspense로 감싼다(그대로 두면 Next가 라우트 전체를 막는 경로로 본다)
export default function OrderPage() {
  return (
    <Suspense>
      <OrderDetail />
    </Suspense>
  );
}
