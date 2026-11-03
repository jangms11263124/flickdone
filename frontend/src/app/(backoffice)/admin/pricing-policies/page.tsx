import type { Metadata } from 'next';
import { PageHeader } from '@/components/layout/page-header';

export const metadata: Metadata = { title: '단가 정책' };

// 11 단가 정책 (F4-02)
export default function PricingPoliciesPage() {
  return <PageHeader title="단가 정책" />;
}
