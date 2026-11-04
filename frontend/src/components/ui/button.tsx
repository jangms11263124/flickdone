import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';
import { LoaderCircle } from 'lucide-react';

// 디자인 시스템 컴포넌트 계약: 알약형·높이 48px(카드 안 보조 행동만 sm 36px, docs/screens.md 5장 44번). 한 행동 그룹에 primary는 하나만 둔다.
// 꺼진 primary는 회색으로 채우고(디자인 시스템), 보조 · 조용한 · 위험 · soft 버튼은 제 모양을 둔 채 흐리게 해
// 누를 수 있는 버튼보다 눈에 띄지 않게 한다 (고르는 칩의 disabled:opacity-60과 같음, docs/screens.md 5장 35번)
const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-button border text-label font-semibold whitespace-nowrap transition-colors select-none disabled:cursor-not-allowed [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        primary:
          'border-transparent bg-primary text-primary-foreground hover:bg-primary-hover active:bg-primary-active disabled:bg-disabled disabled:text-disabled-text',
        secondary:
          'border-input bg-background text-foreground hover:bg-secondary disabled:opacity-60 disabled:hover:bg-background',
        quiet:
          'border-transparent bg-transparent text-muted-foreground hover:bg-accent disabled:opacity-60 disabled:hover:bg-transparent',
        danger:
          'border-danger bg-background text-danger hover:bg-danger-bg disabled:opacity-60 disabled:hover:bg-background',
        // 카드 안 보조 행동: 테두리 없이 옅은 파란 바탕 (아이콘 버튼의 hover 바탕과 같은 색)
        soft: 'border-transparent bg-accent text-accent-foreground hover:bg-accent/70 disabled:opacity-60 disabled:hover:bg-accent',
      },
      size: {
        default: 'min-h-12 px-5.5 py-3 max-md:px-4.5',
        // 카드 안 보조 행동(예: 다시 시도). 보이는 높이는 36px, 누르는 영역은 위아래로 4px씩 넓혀 44px를 지킨다.
        // ::after는 테두리(1px) 안쪽 기준이라 5px씩 뺀다
        sm: 'relative min-h-9 px-4 py-1.5 after:absolute after:inset-x-0 after:-inset-y-1.25',
        // 아이콘만 있는 버튼도 실제 누르는 영역은 44px 이상. aria-label로 이름을 붙인다
        icon: 'size-11',
        // 카드 안 작은 아이콘 버튼. 32px로 보이고, 누르는 영역은 44px (::after는 테두리 안쪽 기준이라 7px씩)
        'icon-sm': 'relative size-8 after:absolute after:-inset-1.75',
      },
    },
    defaultVariants: {
      variant: 'secondary',
      size: 'default',
    },
  },
);

type ButtonProps = React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    /** 처리 중: 누를 수 없게 하고(이중 제출 방지) aria-busy와 처리 중 문구를 보여 준다 */
    loading?: boolean;
    /** 처리 중에 보여 줄 문구 (예: '로그인 중'). 없으면 원래 문구를 그대로 둔다 */
    loadingText?: React.ReactNode;
  };

/** 폼 안에서 실수로 제출되지 않도록 type 기본값은 'button'. 제출 버튼은 type="submit"을 준다 */
function Button({
  className,
  variant = 'secondary',
  size = 'default',
  type = 'button',
  loading = false,
  loadingText,
  disabled,
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      data-slot="button"
      data-variant={variant}
      data-size={size}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    >
      {loading ? (
        <>
          <LoaderCircle className="animate-spin" aria-hidden="true" />
          {size !== 'icon' && size !== 'icon-sm' && (loadingText ?? children)}
        </>
      ) : (
        children
      )}
    </button>
  );
}

export { Button, buttonVariants };
