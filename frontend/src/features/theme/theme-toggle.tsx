'use client';

import { Moon, Sun } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useTheme } from './use-theme';

const SIDE =
  'grid size-7 place-items-center rounded-full transition-colors [&_svg]:size-4';

/**
 * 라이트 · 다크 스위치. 고객 머리글(로그인 · 내 계정 왼쪽)과 백오피스 사이드바(로고 줄 오른쪽)에 둔다.
 * 해(라이트) · 달(다크) 두 칸을 나란히 보이고 지금 테마 칸을 칠한다. 어디를 눌러도 반대 테마로 바뀌고 고른 값을 저장한다.
 * 처음 방문은 시스템 설정을 따른다(백오피스의 '시스템 설정대로' 선택 상자는 이 스위치로 바꿨다, S15P31D110-391)
 */
export function ThemeToggle({ className }: Readonly<{ className?: string }>) {
  const { resolvedTheme, setPreference } = useTheme();
  const dark = resolvedTheme === 'dark';
  return (
    <button
      type="button"
      role="switch"
      aria-checked={dark}
      aria-label="다크 모드"
      onClick={() => setPreference(dark ? 'light' : 'dark')}
      className={cn(
        // 보이는 높이 36px, 누르는 영역은 위아래로 넓혀 44px (docs/ui-rules.md 2.4)
        'relative inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-full border border-border bg-secondary p-0.5 text-muted-foreground transition-colors after:absolute after:inset-x-0 after:-inset-y-1 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(SIDE, !dark && 'bg-background text-foreground shadow-sm')}
      >
        <Sun />
      </span>
      <span
        aria-hidden="true"
        className={cn(SIDE, dark && 'bg-accent text-accent-foreground')}
      >
        <Moon />
      </span>
    </button>
  );
}
