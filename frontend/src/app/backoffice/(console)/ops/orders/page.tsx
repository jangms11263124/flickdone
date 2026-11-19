import type { Metadata } from 'next';
import { Suspense } from 'react';
import { OpsOrderList } from '@/features/ops-orders/components/ops-order-list';

export const metadata: Metadata = { title: '주문 관리' };

// S15P31D110-53: 운영자 주문 목록과 상세 진입 (F4-03). 접근 제어는 backoffice/(console)/layout.tsx가 맡는다
export default function OpsOrdersPage() {
  return (
    <Suspense>
      <OpsOrderList />
    </Suspense>
  );
}
