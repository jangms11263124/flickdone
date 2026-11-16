'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Contrast } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { SkipLink } from '@/components/layout/skip-link';
import { Button } from '@/components/ui/button';
import { ViewerPaletteContext } from '@/features/model-viewer/components/viewer-palette';
import { cn } from '@/lib/utils';
import tokens from '@/styles/tokens.json';

/**
 * 서비스의 라이트·다크 설정을 바꾸지 않는 미술관 전용 베이지·고대비 테마.
 * 번호로 찾기(/exhibits/guide)는 전시장 단말에 띄워 두는 화면이라 고대비 버튼만 두고 로고 · 메뉴 · 바닥글을 숨긴다
 */
export function MuseumShell({ children }: { children: ReactNode }) {
  const [contrast, setContrast] = useState(false);
  const kiosk = usePathname() === '/exhibits/guide';
  const theme = contrast ? 'museum-contrast' : 'museum';
  return (
    <ViewerPaletteContext value={tokens.themes[theme]}>
      <div
        data-theme={theme}
        style={{ colorScheme: contrast ? 'dark' : 'light' }}
        className="flex min-h-dvh flex-1 flex-col bg-background text-foreground"
      >
        <SkipLink />
        <header className="border-b border-border px-4 md:px-8">
          <div className="mx-auto flex max-w-content flex-wrap items-center justify-between gap-4 py-5">
            {!kiosk && (
              <Link
                href="/exhibits"
                className="grid min-h-11 content-center gap-1 rounded-field focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary"
                aria-label="촉각 미술관 홈"
              >
                <span className="text-title font-bold tracking-widest">
                  TACTILE MUSEUM
                </span>
                <span className="text-caption text-muted-foreground">
                  손끝으로 만나는 미술관
                </span>
              </Link>
            )}
            <div
              className={cn(
                'flex flex-wrap items-center gap-4',
                kiosk && 'ml-auto',
              )}
            >
              {!kiosk && (
                <nav
                  aria-label="미술관 메뉴"
                  className="flex items-center gap-4 text-label"
                >
                  <Link
                    href="/exhibits#collection"
                    className="inline-flex min-h-11 items-center rounded-field hover:underline focus-visible:outline-2 focus-visible:outline-primary"
                  >
                    작품 둘러보기
                  </Link>
                  <Link
                    href="/exhibits/guide"
                    className="inline-flex min-h-11 items-center rounded-field hover:underline focus-visible:outline-2 focus-visible:outline-primary"
                  >
                    번호로 찾기
                  </Link>
                </nav>
              )}
              <Button
                aria-pressed={contrast}
                onClick={() => setContrast((value) => !value)}
              >
                <Contrast aria-hidden="true" className="size-4" />
                고대비
              </Button>
            </div>
          </div>
        </header>
        {children}
        {!kiosk && (
          <footer className="border-t border-border px-4 py-8 md:px-8">
            <div className="mx-auto flex max-w-content flex-wrap justify-between gap-4 text-caption text-muted-foreground">
              <p>같은 그림, 새로운 감각. 모두를 위한 촉각 미술관.</p>
              <Link
                href="/"
                className="inline-flex min-h-11 items-center rounded-field hover:underline focus-visible:outline-2 focus-visible:outline-primary"
              >
                flickdone 서비스 홈
              </Link>
            </div>
          </footer>
        )}
      </div>
    </ViewerPaletteContext>
  );
}
