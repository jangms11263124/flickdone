import { RequireAuth } from '@/features/auth/components/require-auth';

// 내 정보 · 탈퇴는 고객 로그인 필요 (docs/screens.md 3장 권한 CUSTOMER, 탈퇴 API도 고객만)
export default function MeLayout({ children }: LayoutProps<'/me'>) {
  return <RequireAuth roles={['CUSTOMER']}>{children}</RequireAuth>;
}
