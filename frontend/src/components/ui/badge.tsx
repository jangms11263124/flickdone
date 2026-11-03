import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';
import { Check, TriangleAlert, X, type LucideIcon } from 'lucide-react';

const badgeVariants = cva(
  'inline-flex w-fit shrink-0 items-center gap-1.5 rounded-badge px-2.5 py-1.25 text-caption font-semibold whitespace-nowrap [&>svg]:pointer-events-none [&>svg]:size-3.5 [&>svg]:shrink-0',
  {
    variants: {
      tone: {
        neutral: 'bg-secondary text-muted-foreground',
        success: 'bg-success-bg text-success',
        info: 'bg-info-bg text-info',
        warning: 'bg-warning-bg text-warning',
        danger: 'bg-danger-bg text-danger',
        // 보라는 'AI 제안' 배지에만 쓴다 (디자인 시스템 색상 기준)
        lavender: 'bg-lavender text-lavender-text',
        // 고객 화면 상태(docs/screens.md 5장 27번): 배경 없이 글자만, 글자 크기는 색 배지와 같다. plain은 진행 중, muted는 끝난 것
        plain: 'bg-transparent px-0 py-0 text-foreground',
        muted: 'bg-transparent px-0 py-0 text-muted-foreground',
      },
    },
    defaultVariants: {
      tone: 'neutral',
    },
  },
);

type BadgeTone = NonNullable<VariantProps<typeof badgeVariants>['tone']>;

// 결과·판정 배지는 색만으로 구분하지 않게 아이콘을 함께 붙인다 (디자인 시스템 PASS·WARN·FAIL 예시)
const DEFAULT_ICONS: Partial<Record<BadgeTone, LucideIcon>> = {
  success: Check,
  warning: TriangleAlert,
  danger: X,
};

type BadgeProps = React.ComponentProps<'span'> & {
  tone?: BadgeTone;
  /** 문구 앞 아이콘. 기본은 success·warning·danger에만 붙고, null이면 뺀다 */
  icon?: LucideIcon | null;
};

/** 상태 문구는 항상 글자로 쓴다 (예: 'PASS · 제작 가능'). 어떤 상태를 어떤 톤으로 보일지는 화면 쪽에서 정한다 */
function Badge({
  className,
  tone = 'neutral',
  icon,
  children,
  ...props
}: BadgeProps) {
  const Icon = icon === undefined ? DEFAULT_ICONS[tone] : icon;

  return (
    <span
      data-slot="badge"
      data-tone={tone}
      className={cn(badgeVariants({ tone }), className)}
      {...props}
    >
      {Icon && <Icon aria-hidden="true" />}
      {children}
    </span>
  );
}

export { Badge, badgeVariants };
export type { BadgeTone };
