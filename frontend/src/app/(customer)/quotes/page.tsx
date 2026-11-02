import type { Metadata } from 'next';
import { Suspense } from 'react';
import { RequireAuth } from '@/features/auth/components/require-auth';
import { QuoteHistory } from '@/features/history/components/quote-history';

export const metadata: Metadata = { title: '내 견적' };

// 08 견적 이력 (F3-06, F2-08). 고객 로그인 필요 (위 quotes/layout.tsx는 비회원도 들어오는 02 · 05용).
// 조건 · 페이지(?status=&page=)를 읽는 부분은 요청 때 그려지므로 Suspense로 감싼다
export default function QuotesPage() {
  return (
    <RequireAuth roles={['CUSTOMER']}>
      <Suspense>
        <QuoteHistory />
      </Suspense>
    </RequireAuth>
  );
}
