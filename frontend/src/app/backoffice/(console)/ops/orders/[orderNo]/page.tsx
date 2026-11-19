import type { Metadata } from 'next';
import { Suspense } from 'react';
import { OpsOrderDetail } from '@/features/ops-orders/components/ops-order-detail';

export const metadata: Metadata = { title: '주문 상세' };

export default function OpsOrderDetailPage() {
  return (
    <Suspense>
      <OpsOrderDetail />
    </Suspense>
  );
}
