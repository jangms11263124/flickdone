'use client';

import { Moon, Sun } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { THEME_ENABLED } from './theme-config';
import { useTheme } from './use-theme';

/**
 * 고객 머리글의 라이트 · 다크 바꾸기 버튼. 로그인 · 내 계정 왼쪽에 아이콘 하나로 둔다.
 * 지금 보이는 테마의 반대로 바꾸고 고른 값을 저장한다(시스템 설정은 운영 사이드바 선택 상자에서 고른다).
 * 아이콘은 누르면 바뀔 테마를 보인다(다크에서 해, 라이트에서 달)
 */
export function ThemeToggle({ className }: Readonly<{ className?: string }>) {
  if (!THEME_ENABLED) return null;
  return <EnabledThemeToggle className={className} />;
}

function EnabledThemeToggle({ className }: Readonly<{ className?: string }>) {
  const { resolvedTheme, setPreference } = useTheme();
  const dark = resolvedTheme === 'dark';
  const label = dark ? '라이트 모드로 바꾸기' : '다크 모드로 바꾸기';
  return (
    <Button
      variant="quiet"
      size="icon"
      aria-label={label}
      title={label}
      onClick={() => setPreference(dark ? 'light' : 'dark')}
      className={className}
    >
      {dark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
    </Button>
  );
}
