import { RequireAuth } from '@/features/auth/components/require-auth';

// 파일 올리기(02 빈 상태)는 고객 로그인 필요. 비회원 견적은 P1 (docs/screens.md 5장 1번)
export default function QuoteLayout({ children }: LayoutProps<'/quote'>) {
  return <RequireAuth roles={['CUSTOMER']}>{children}</RequireAuth>;
}
