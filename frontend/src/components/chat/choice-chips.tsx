'use client';

import { useId, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** 고르는 칩 · 카드 공통 모양. 고른 것은 파란 테두리 · 배경으로, 키보드 포커스는 링으로 보인다 */
export const choiceClassName =
  'cursor-pointer border border-input bg-background transition-colors hover:bg-secondary has-checked:border-primary has-checked:bg-info-bg has-checked:ring-1 has-checked:ring-primary has-focus-visible:ring-2 has-focus-visible:ring-ring has-disabled:cursor-not-allowed has-disabled:opacity-60';

export type ChoiceOption<T extends string> = {
  value: T;
  label: ReactNode;
  /** 이름 아래 작은 글 (금액 · '추천' 등) */
  detail?: ReactNode;
};

type ChoiceChipsProps<T extends string> = {
  /** 묶음 이름 (화면 읽기 프로그램용, 화면에는 보이지 않는다) */
  legend: string;
  options: readonly ChoiceOption<T>[];
  value: T | null;
  onValueChange: (value: T) => void;
  disabled?: boolean;
  /** sm: 대화 카드 안 짧은 값(크기 30 · 40 · 60). 보이는 높이 36px, 누르는 영역은 위아래로 넓혀 44px */
  size?: 'default' | 'sm';
  className?: string;
};

/** 칩 크기. 금액처럼 두 줄이 들어가는 칩은 default, 숫자 · 짧은 말 하나는 sm */
const CHIP_SIZE = {
  default: 'min-h-11 rounded-card px-3.5 py-2',
  sm: 'relative min-h-9 rounded-button px-3 py-1 after:absolute after:inset-x-0 after:-inset-y-1',
} as const;

/**
 * 하나만 고르는 선택지 칩 (와이어프레임 v1.1 02 되물음 '스탠다드 화이트 · 추천 · 202,675원').
 * 라디오 버튼이라 화살표 키로 옮겨 고를 수 있다
 */
export function ChoiceChips<T extends string>({
  legend,
  options,
  value,
  onValueChange,
  disabled = false,
  size = 'default',
  className,
}: Readonly<ChoiceChipsProps<T>>) {
  const name = useId();
  return (
    <fieldset
      disabled={disabled}
      className={cn('flex flex-wrap gap-2', className)}
    >
      <legend className="sr-only">{legend}</legend>
      {options.map((option) => (
        <label
          key={option.value}
          className={cn(
            choiceClassName,
            'grid content-center gap-0.5 text-label',
            CHIP_SIZE[size],
          )}
        >
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={option.value === value}
            onChange={() => onValueChange(option.value)}
            className="sr-only"
          />
          <span className="font-semibold text-foreground">{option.label}</span>
          {option.detail && (
            <span className="text-caption text-muted-foreground">
              {option.detail}
            </span>
          )}
        </label>
      ))}
    </fieldset>
  );
}
