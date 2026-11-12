import type { Metadata } from 'next';
import { Suspense } from 'react';
import { THEME_BOOTSTRAP_SCRIPT } from '@/features/theme/theme-config';
import { ThemeSync } from '@/features/theme/theme-sync';
import { SessionBootstrap } from '@/features/auth/components/session-bootstrap';
import { InputModalitySync } from '@/components/layout/input-modality';
import '@/styles/globals.css';

export const metadata: Metadata = {
  title: {
    default: 'flickdone',
    template: '%s | flickdone',
  },
  description:
    'STL·OBJ 파일을 올리면 AI가 요구사항을 해석하고 3D프린팅 견적을 자동으로 산출하는 주문 서비스',
};

export default function RootLayout({ children }: LayoutProps<'/'>) {
  // 스크립트에서 첫 페인트 전에 실제 테마를 적용한다. 검수 스위치가 꺼져 있으면 다크 유지.
  // sf-app: 디자인 시스템 루트 클래스. 인쇄는 라이트 색으로 나온다 (tokens.css의 @media print)
  return (
    <html
      lang="ko"
      data-theme="dark"
      suppressHydrationWarning
      className="h-full antialiased"
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP_SCRIPT }} />
      </head>
      <body className="sf-app flex min-h-full flex-col">
        <Suspense fallback={null}>
          <ThemeSync />
        </Suspense>
        <SessionBootstrap />
        <InputModalitySync />
        {children}
      </body>
    </html>
  );
}
