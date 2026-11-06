import type { Metadata } from 'next';
import { PricingScreen } from '@/features/masters/components/pricing-screen';

export const metadata: Metadata = { title: '단가 정책' };

// 11 단가 정책 (F4-02)
export default function PricingPoliciesPage() {
  return <PricingScreen />;
}
