import type { Metadata } from 'next';
import { Suspense } from 'react';
import { OpsDashboard } from '@/features/ops-dashboard/components/ops-dashboard';

export const metadata: Metadata = { title: '주문 현황' };

// 12 주문 현황판 · 통계 (F4-05, P1). 요약은 S15P31D110-82, 추이 차트는 83.
// 조회 기간(?from=&to=)을 읽는 부분은 요청 때 그려지므로 Suspense로 감싼다. 접근 제어는 backoffice/(console)/layout.tsx가 맡는다
export default function DashboardPage() {
  return (
    <Suspense>
      <OpsDashboard />
    </Suspense>
  );
}
