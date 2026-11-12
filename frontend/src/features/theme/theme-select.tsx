'use client';

import { useId } from 'react';
import { cn } from '@/lib/utils';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import { THEME_ENABLED, type ThemePreference } from './theme-config';
import { useTheme } from './use-theme';

export function ThemeSelect({ className }: Readonly<{ className?: string }>) {
  if (!THEME_ENABLED) return null;
  return <EnabledThemeSelect className={className} />;
}

function EnabledThemeSelect({ className }: Readonly<{ className?: string }>) {
  const id = useId();
  const { preference, setPreference } = useTheme();
  return (
    <div className={cn('w-44 shrink-0', className)}>
      <label htmlFor={id} className="sr-only">
        화면 테마
      </label>
      <NativeSelect
        id={id}
        value={preference}
        onChange={(event) =>
          setPreference(event.target.value as ThemePreference)
        }
      >
        <NativeSelectOption value="light">라이트</NativeSelectOption>
        <NativeSelectOption value="dark">다크</NativeSelectOption>
        <NativeSelectOption value="system">시스템 설정대로</NativeSelectOption>
      </NativeSelect>
    </div>
  );
}
