import { RequireAuth } from '@/features/auth/components/require-auth';

// 파일 올리기(02 빈 상태)는 비회원도 들어온다. 첫 업로드 때 비회원 세션을 연다 (정의서 3장, docs/screens.md 5장 1번)
export default function QuoteLayout({ children }: LayoutProps<'/quote'>) {
  return (
    <RequireAuth roles={['CUSTOMER']} allowGuest>
      {children}
    </RequireAuth>
  );
}
