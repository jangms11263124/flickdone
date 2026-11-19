import { BackofficeSidebar } from '@/components/layout/backoffice-sidebar';
import { RequireAuth } from '@/features/auth/components/require-auth';

// 백오피스 화면(09~13) 공통 레이아웃. 역할별 사이드바와 본문 두 칸 (docs/screens.md 2장)
// 좁은 화면(lg 미만)은 사이드바가 위쪽 막대가 되어 위아래로 쌓인다. 본문은 min-w-0이라 넓은 표가 사이드바를 밀지 않는다
export default function BackofficeLayout({ children }: LayoutProps<'/'>) {
  return (
    <RequireAuth roles={['OPERATOR', 'ADMIN']}>
      <div className="flex flex-1 flex-col lg:flex-row">
        <BackofficeSidebar />
        <main className="flex min-w-0 flex-1 flex-col bg-canvas">
          {children}
        </main>
      </div>
    </RequireAuth>
  );
}
