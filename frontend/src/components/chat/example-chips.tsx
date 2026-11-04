'use client';

import { useId } from 'react';
import { cn } from '@/lib/utils';

type ExampleChipsProps = {
  /** 칩 앞 이름 (와이어프레임 '눌러서 채우기' · '이런 것도') */
  label: string;
  examples: readonly string[];
  /** 누른 예시 글. 보내지 않고 입력창만 채우는 데 쓴다 */
  onPick: (text: string) => void;
  disabled?: boolean;
  className?: string;
};

/** 눌러서 입력창을 채우는 예시 칩 (와이어프레임 v1.1 02). 예시는 따옴표로 감싸 보여 준다 */
export function ExampleChips({
  label,
  examples,
  onPick,
  disabled = false,
  className,
}: Readonly<ExampleChipsProps>) {
  const labelId = useId();
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className={cn('flex flex-wrap items-center gap-2', className)}
    >
      <span id={labelId} className="text-caption text-muted-foreground">
        {label}
      </span>
      {examples.map((example) => (
        <button
          key={example}
          type="button"
          disabled={disabled}
          onClick={() => onPick(example)}
          className="inline-flex min-h-11 items-center rounded-button border border-input bg-background px-3.5 text-label text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60"
        >
          “{example}”
        </button>
      ))}
    </div>
  );
}
