'use client';

import { useLayoutEffect } from 'react';
import { usePathname } from 'next/navigation';
import { getThemeController } from './theme-store';
import { useTheme } from './use-theme';

// 동적 경로의 usePathname은 Cache Components에서 Suspense 안에 둔다.
export function ThemeSync() {
  const pathname = usePathname();
  useTheme();
  useLayoutEffect(() => {
    getThemeController().setPathname(pathname);
  }, [pathname]);
  return null;
}
