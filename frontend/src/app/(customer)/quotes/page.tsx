import type { Metadata } from 'next';
import { RequireAuth } from '@/features/auth/components/require-auth';

export const metadata: Metadata = { title: '내 견적' };

// 08 견적 이력 (F3-06, F2-08). 고객 로그인 필요 (위 quotes/layout.tsx는 비회원도 들어오는 02 · 05용)
export default function QuotesPage() {
  return (
    <RequireAuth roles={['CUSTOMER']}>
      <h1>내 견적</h1>
    </RequireAuth>
  );
}
