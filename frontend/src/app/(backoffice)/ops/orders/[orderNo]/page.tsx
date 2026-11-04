import type { Metadata } from 'next';
import { Suspense } from 'react';
import { OpsOrderEntry } from '@/features/ops-orders/components/ops-order-entry';

export const metadata: Metadata = { title: '주문 상세' };

export default function OpsOrderEntryPage() {
  return (
    <Suspense>
      <OpsOrderEntry />
    </Suspense>
  );
}
