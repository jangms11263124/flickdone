'use client';

import { useId } from 'react';
import { cn } from '@/lib/utils';

export type SegmentedOption<T extends string> = {
  value: T;
  label: string;
};

/**
 * 붙어 있는 알약 모양 중 하나 고르기 (와이어프레임 EditUploaded '원본 · 수정 1 · 구멍 5mm'). 라디오 버튼이라 화살표 키로 옮겨 고른다. 고른 칸은 배경 · 굵은 글씨로 보인다.
 * 칸이 많아 좁은 화면을 넘으면 다음 줄로 내려간다. 보이는 칸은 36px이고 누르는 영역은 위아래로 늘려 44px이다
 */
export function Segmented<T extends string>({
  legend,
  options,
  value,
  onValueChange,
  disabled = false,
  className,
}: Readonly<{
  /** 묶음 이름 (화면 읽기 프로그램용, 화면에는 보이지 않는다) */
  legend: string;
  options: readonly SegmentedOption<T>[];
  value: T;
  onValueChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}>) {
  const name = useId();
  return (
    <fieldset
      disabled={disabled}
      className={cn(
        'inline-flex max-w-full flex-wrap gap-1 rounded-button border border-border bg-card p-1',
        className,
      )}
    >
      <legend className="sr-only">{legend}</legend>
      {options.map((option) => (
        <label
          key={option.value}
          className="relative inline-flex min-h-9 cursor-pointer items-center rounded-button px-3.5 text-label text-muted-foreground transition-colors after:absolute after:inset-x-0 after:-inset-y-1 hover:text-foreground has-checked:bg-accent has-checked:font-semibold has-checked:text-foreground has-focus-visible:ring-3 has-focus-visible:ring-ring has-disabled:cursor-not-allowed has-disabled:opacity-60"
        >
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={option.value === value}
            onChange={() => onValueChange(option.value)}
            className="sr-only"
          />
          {option.label}
        </label>
      ))}
    </fieldset>
  );
}
