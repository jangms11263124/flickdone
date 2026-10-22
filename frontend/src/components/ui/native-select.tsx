'use client';

import * as React from 'react';
import { cn } from '@/lib/utils';
import { ChevronDownIcon } from 'lucide-react';
import { controlClassName, useFieldControl } from './field';

// 휴대폰에서도 OS 기본 선택 화면이 열리도록 브라우저 select를 쓴다. className은 바깥 상자에 붙는다
function NativeSelect({ className, ...props }: React.ComponentProps<'select'>) {
  const controlProps = useFieldControl(props);

  return (
    <div
      data-slot="native-select-wrapper"
      className={cn('relative w-full', className)}
    >
      <select
        data-slot="native-select"
        className={cn(controlClassName, 'cursor-pointer appearance-none pr-10')}
        {...controlProps}
      />
      <ChevronDownIcon
        className="pointer-events-none absolute top-1/2 right-3.5 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
        data-slot="native-select-icon"
      />
    </div>
  );
}

function NativeSelectOption({
  className,
  ...props
}: React.ComponentProps<'option'>) {
  return (
    <option
      data-slot="native-select-option"
      className={cn('bg-[Canvas] text-[CanvasText]', className)}
      {...props}
    />
  );
}

function NativeSelectOptGroup({
  className,
  ...props
}: React.ComponentProps<'optgroup'>) {
  return (
    <optgroup
      data-slot="native-select-optgroup"
      className={cn('bg-[Canvas] text-[CanvasText]', className)}
      {...props}
    />
  );
}

export { NativeSelect, NativeSelectOptGroup, NativeSelectOption };
