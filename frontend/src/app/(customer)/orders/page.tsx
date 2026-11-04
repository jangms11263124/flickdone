import type { Metadata } from 'next';
import { Suspense } from 'react';
import { OrderHistory } from '@/features/history/components/order-history';

export const metadata: Metadata = { title: '내 주문' };

// 08 주문 이력 (F3-06). 조건 · 페이지(?status=&page=)를 읽는 부분은 요청 때 그려지므로 Suspense로 감싼다
export default function OrdersPage() {
  return (
    <Suspense>
      <OrderHistory />
    </Suspense>
  );
}
