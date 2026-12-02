'use client';

import { useId } from 'react';
import { cn } from '@/lib/utils';
import type { LengthUnit } from '../utils/model-file';

const UNITS: { value: LengthUnit; label: string }[] = [
  { value: 'MM', label: 'mm' },
  { value: 'INCH', label: 'inch' },
];

type UnitFieldProps = {
  value: LengthUnit;
  onValueChange: (unit: LengthUnit) => void;
  /** 칸 이름. 이미 올린 파일의 치수 옆에 둘 때는 무엇의 단위인지 밝힌다 (예: '추가할 파일 단위') */
  label?: string;
  disabled?: boolean;
  className?: string;
};

/**
 * 올릴 파일의 단위 mm · inch (docs/screens.md 5장 12 · 36번). 하나만 고르는 칸이라 라디오 버튼이다.
 * 첫 화면(ModelDropZone)과 제작 조건 화면이 같은 모양으로 쓴다
 */
export function UnitField({
  value,
  onValueChange,
  label = '단위',
  disabled = false,
  className,
}: Readonly<UnitFieldProps>) {
  // 같은 화면에 다른 단위 칸이 있어도 그룹이 섞이지 않게 name을 따로 만든다
  const name = useId();
  // 이름은 그룹에 한 번만 붙인다. 보이는 이름 글자까지 그룹 안에서 읽히면 '단위 단위'처럼 두 번 들린다
  return (
    <div
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled || undefined}
      className={cn('flex items-center gap-4', className)}
    >
      <span aria-hidden="true" className="text-label text-muted-foreground">
        {label}
      </span>
      {UNITS.map((option) => (
        <label
          key={option.value}
          className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-label has-disabled:cursor-not-allowed has-disabled:opacity-60"
        >
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            onChange={() => onValueChange(option.value)}
            disabled={disabled}
            className="size-4 accent-primary"
          />
          {option.label}
        </label>
      ))}
    </div>
  );
}
