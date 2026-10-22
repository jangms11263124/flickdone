'use client';

import * as React from 'react';
import { cn } from '@/lib/utils';
import { controlClassName, useFieldControl } from './field';

function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  const controlProps = useFieldControl(props);

  return (
    <input
      type={type}
      data-slot="input"
      className={cn(controlClassName, className)}
      {...controlProps}
    />
  );
}

export { Input };
