import type { Metadata } from 'next';
import { Suspense } from 'react';
import { RequireAuth } from '@/features/auth/components/require-auth';
import { OpsOrderList } from '@/features/ops-orders/components/ops-order-list';

export const metadata: Metadata = { title: '주문 관리' };

// S15P31D110-53: 운영자 주문 목록과 상세 진입 (F4-03)
export default function OpsOrdersPage() {
  return (
    <Suspense>
      <RequireAuth roles={['OPERATOR', 'ADMIN']}>
        <OpsOrderList />
      </RequireAuth>
    </Suspense>
  );
}
