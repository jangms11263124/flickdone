import { FlickdoneLogo } from '@/components/layout/flickdone-logo';
import { ThemeToggle } from '@/features/theme/theme-toggle';

// 관리자 로그인 레이아웃. 고객 헤더 · 백오피스 사이드바 없이 로고와 라이트 · 다크 스위치만 둔다.
// 로그인 전이라 갈 곳이 없어 로고는 링크가 아니다(그림은 읽지 않고 이름으로 읽힌다, docs/ui-rules.md 3.20)
export default function BackofficeLoginLayout({
  children,
}: LayoutProps<'/backoffice/login'>) {
  return (
    <>
      <header className="flex h-14 items-center justify-between gap-4 px-4 md:px-8">
        <div
          role="img"
          aria-label="flickdone 백오피스"
          className="flex shrink-0 items-center gap-2.5"
        >
          <FlickdoneLogo className="h-9 w-auto text-foreground" />
          <span className="text-label font-semibold text-muted-foreground">
            백오피스
          </span>
        </div>
        <ThemeToggle />
      </header>
      <main className="mx-auto flex w-full max-w-content flex-1 flex-col px-4 md:px-8">
        {children}
      </main>
    </>
  );
}
