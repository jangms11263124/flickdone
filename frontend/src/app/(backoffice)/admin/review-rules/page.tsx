import type { Metadata } from 'next';
import { PageHeader } from '@/components/layout/page-header';

export const metadata: Metadata = { title: '검토 조건 · DFM 기준값' };

// 13 검토 조건 · DFM 기준값 (F4-06, P1)
export default function ReviewRulesPage() {
  return <PageHeader title="검토 조건 · DFM 기준값" />;
}
