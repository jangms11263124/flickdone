import type { Metadata } from 'next';
import { PageHeader } from '@/components/layout/page-header';

export const metadata: Metadata = { title: '주문 현황' };

// 12 주문 현황판 · 통계 (F4-05, P1)
export default function DashboardPage() {
  return <PageHeader title="주문 현황" />;
}
