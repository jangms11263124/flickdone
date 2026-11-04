'use client';

import * as React from 'react';
import { cn } from '@/lib/utils';
import { controlClassName, useFieldControl } from './field';

function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  const controlProps = useFieldControl(props);

  return (
    <textarea
      data-slot="textarea"
      className={cn(controlClassName, 'min-h-24 resize-y', className)}
      {...controlProps}
    />
  );
}

export { Textarea };
