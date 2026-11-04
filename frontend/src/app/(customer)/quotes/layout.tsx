import { RequireAuth } from '@/features/auth/components/require-auth';

// 제작 조건(02) · 견적서(05 · 06)는 비회원도 자기 세션의 견적이면 본다 (정의서 3장 "견적 확인까지 비회원").
// 견적 이력(08, quotes/page.tsx)과 주문 확정(05-3, [quoteNo]/order/layout.tsx)은 각자 로그인을 받는다 (docs/screens.md 5장 1번)
export default function QuotesLayout({ children }: LayoutProps<'/quotes'>) {
  return (
    <RequireAuth roles={['CUSTOMER']} allowGuest>
      {children}
    </RequireAuth>
  );
}
