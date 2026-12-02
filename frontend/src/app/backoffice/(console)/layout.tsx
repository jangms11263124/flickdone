import { BackofficeSidebar } from '@/components/layout/backoffice-sidebar';
import { RequireAuth } from '@/features/auth/components/require-auth';
import { DfmCheckBanner } from '@/features/master-mode/components/dfm-check-banner';

// 백오피스 화면(09~13) 공통 레이아웃. 역할별 사이드바와 본문 두 칸 (docs/screens.md 2장)
// 좁은 화면(lg 미만)은 사이드바가 위쪽 막대가 되어 위아래로 쌓인다. 본문은 min-w-0이라 넓은 표가 사이드바를 밀지 않는다
// 본문 위에는 DFM 검증이 꺼져 있을 때만 알림을 보인다(마스터 모드 설정)
export default function BackofficeLayout({ children }: LayoutProps<'/'>) {
  return (
    <RequireAuth roles={['OPERATOR', 'ADMIN']}>
      <div className="flex flex-1 flex-col lg:flex-row">
        <BackofficeSidebar />
        <main className="flex min-w-0 flex-1 flex-col bg-canvas">
          <DfmCheckBanner />
          {children}
        </main>
      </div>
    </RequireAuth>
  );
}
