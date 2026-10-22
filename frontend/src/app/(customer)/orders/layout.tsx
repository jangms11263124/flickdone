import { RequireAuth } from '@/features/auth/components/require-auth';

// 주문 목록(08)·주문 상세(07)는 고객 로그인 필요 (docs/screens.md 1장 권한 CUSTOMER)
export default function OrdersLayout({ children }: LayoutProps<'/orders'>) {
  return <RequireAuth roles={['CUSTOMER']}>{children}</RequireAuth>;
}
