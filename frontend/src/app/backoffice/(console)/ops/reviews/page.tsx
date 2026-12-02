import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ReviewQueue } from '@/features/review-queue/components/review-queue';

export const metadata: Metadata = { title: '견적 검토' };

// 09 견적 검토 큐 (목록 + 상세) (F4-01, F2-05, F2-09). 접근 제어는 backoffice/(console)/layout.tsx가 맡는다
export default function ReviewsPage() {
  return (
    <Suspense>
      <ReviewQueue />
    </Suspense>
  );
}
