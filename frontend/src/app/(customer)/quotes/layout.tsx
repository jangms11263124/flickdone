import { RequireAuth } from '@/features/auth/components/require-auth';

// 견적 이력(08)·제작 조건(02)·견적서(05·06)·주문 확정(05-3)은 고객 로그인 필요. 비회원 견적은 P1 (docs/screens.md 5장 1번)
export default function QuotesLayout({ children }: LayoutProps<'/quotes'>) {
  return <RequireAuth roles={['CUSTOMER']}>{children}</RequireAuth>;
}
