import type { Metadata } from 'next';
import { Suspense } from 'react';
import { RequireAuth } from '@/features/auth/components/require-auth';
import { ReviewQueue } from '@/features/review-queue/components/review-queue';

export const metadata: Metadata = { title: '견적 검토' };

// 09 견적 검토 큐 (목록 + 상세) (F4-01, F2-05, F2-09)
export default function ReviewsPage() {
  return (
    <RequireAuth roles={['OPERATOR', 'ADMIN']}>
      <Suspense>
        <ReviewQueue />
      </Suspense>
    </RequireAuth>
  );
}
