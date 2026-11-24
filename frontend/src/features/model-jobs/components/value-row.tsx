'use client';

import { useId, type ReactNode, type Ref } from 'react';
import { Input } from '@/components/ui/input';
import type { Range } from '../utils/plan-draft';

/**
 * 숫자 칸 하나: 앞 이름 · 입력 · mm를 한 덩어리로 묶어 좁은 화면에서도 "구멍 [4] mm"가 갈라지지 않게 한다.
 * 확인 카드(GenConfirm)와 수치 고치기 카드(PreciseValues)가 같이 쓴다
 */
export function MmInput({
  ref,
  value,
  label,
  prefix,
  range,
  errorId,
  onChange,
  onBlur,
  disabled = false,
}: Readonly<{
  ref?: Ref<HTMLInputElement>;
  value: string;
  /** 화면 읽기 프로그램용 이름 */
  label: string;
  prefix?: string;
  range: Range;
  /** 보이는 오류 문구의 id. 있으면 칸이 틀렸다고 알린다 */
  errorId?: string;
  onChange: (text: string) => void;
  onBlur?: () => void;
  disabled?: boolean;
}>) {
  return (
    <span className="inline-flex items-center gap-1 text-label text-muted-foreground">
      {prefix}
      <Input
        ref={ref}
        type="number"
        inputMode="decimal"
        step="any"
        min={range.min}
        max={range.max}
        value={value}
        aria-label={label}
        aria-invalid={errorId ? true : undefined}
        aria-describedby={errorId}
        onChange={(event) => onChange(event.currentTarget.value)}
        onBlur={onBlur}
        disabled={disabled}
        // 마우스를 올리면 생기는 위아래 화살표가 좁은 칸을 가리지 않게 숨긴다
        className="min-h-9 w-10 [appearance:textfield] px-0.5 py-1 text-center tabular-nums [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      mm
    </span>
  );
}

/** 이름 · 입력 줄. AI 대화 칸이 좁아 이름을 위에 두고, 입력은 넘치면 다음 줄로 내려간다 */
export function ValueRow({
  label,
  errors,
  children,
}: Readonly<{
  label: string;
  /** 입력의 aria-describedby가 가리키는 오류 문구 */
  errors: { id: string; message: string }[];
  children: ReactNode;
}>) {
  const labelId = useId();
  return (
    <fieldset aria-labelledby={labelId} className="grid min-w-0 gap-1">
      <span id={labelId} className="text-caption text-muted-foreground">
        {label}
      </span>
      <div className="flex flex-wrap items-center gap-1.5">{children}</div>
      {errors.map((error) => (
        <p key={error.id} id={error.id} className="text-caption text-danger">
          {error.message}
        </p>
      ))}
    </fieldset>
  );
}
