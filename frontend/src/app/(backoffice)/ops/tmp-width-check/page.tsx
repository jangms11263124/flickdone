import { Suspense } from 'react';
import { ReviewQueue } from '@/features/review-queue/components/review-queue';

export default function Page() {
  return (
    <Suspense>
      <ReviewQueue />
    </Suspense>
  );
}
