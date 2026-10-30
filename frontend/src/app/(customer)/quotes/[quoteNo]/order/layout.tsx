import { RequireAuth } from '@/features/auth/components/require-auth';

// 05-3 주문 정보 · 확정은 로그인 필수 (정의서 3장 P0). 비회원이면 로그인으로 보내고,
// 로그인 직후 이 견적을 계정으로 가져온 뒤 돌아온다 (session-store startSession의 claim)
export default function QuoteOrderLayout({
  children,
}: LayoutProps<'/quotes/[quoteNo]/order'>) {
  return <RequireAuth roles={['CUSTOMER']}>{children}</RequireAuth>;
}
