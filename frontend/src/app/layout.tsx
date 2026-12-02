import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { Suspense } from 'react';
import { THEME_BOOTSTRAP_SCRIPT } from '@/features/theme/theme-config';
import { ThemeSync } from '@/features/theme/theme-sync';
import { SessionBootstrap } from '@/features/auth/components/session-bootstrap';
import { InputModalitySync } from '@/components/layout/input-modality';
import { NONCE_HEADER } from '@/lib/csp';
import '@/styles/globals.css';

export const metadata: Metadata = {
  title: {
    default: 'flickdone',
    template: '%s | flickdone',
  },
  description:
    'STL·OBJ 파일을 올리면 AI가 요구사항을 해석하고 3D프린팅 견적을 자동으로 산출하는 주문 서비스',
};

/**
 * 화면은 모두 요청 때 그린다. CSP nonce(proxy.ts)는 요청마다 달라서, 빌드 때 미리 만든 HTML의 인라인
 * 스크립트(테마 · Next 데이터)에는 붙지 않고 브라우저가 막는다(Next CSP 안내 "nonce는 동적 렌더링 필요").
 * 아래에서 요청 헤더를 읽어 모든 화면이 요청 때 그려지고, `instant = false`는 Cache Components가
 * 루트 레이아웃이 요청을 기다리는 것을 오류로 보지 않게 한다
 */
export const instant = false;

export default async function RootLayout({ children }: LayoutProps<'/'>) {
  const nonce = (await headers()).get(NONCE_HEADER) ?? undefined;
  // 스크립트에서 첫 페인트 전에 실제 테마를 적용한다. 랜딩은 다크로 유지한다.
  // sf-app: 디자인 시스템 루트 클래스. 인쇄는 라이트 색으로 나온다 (tokens.css의 @media print)
  return (
    <html
      lang="ko"
      data-theme="dark"
      suppressHydrationWarning
      className="h-full antialiased"
    >
      <head>
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP_SCRIPT }}
        />
      </head>
      <body className="sf-app flex min-h-full flex-col">
        <Suspense fallback={null}>
          <ThemeSync />
        </Suspense>
        {/* 주소(usePathname)로 고객 · 관리자 로그인 쪽을 정한다. 동적 경로는 Cache Components에서 Suspense 안에 둔다 */}
        <Suspense fallback={null}>
          <SessionBootstrap />
        </Suspense>
        <InputModalitySync />
        {children}
      </body>
    </html>
  );
}
