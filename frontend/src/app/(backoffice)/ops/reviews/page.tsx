import type { Metadata } from 'next';
import { PageHeader } from '@/components/layout/page-header';

export const metadata: Metadata = { title: '견적 검토' };

// 09 견적 검토 큐 (목록 + 상세) (F4-01, F2-05, F2-09)
export default function ReviewsPage() {
  return <PageHeader title="견적 검토" />;
}
