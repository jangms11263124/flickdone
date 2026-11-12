import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';
import { LoaderCircle } from 'lucide-react';

// 디자인 시스템 컴포넌트 계약: 알약형·높이 48px(카드 안 보조 행동만 sm 36px, docs/screens.md 5장 44번). 한 행동 그룹에 primary는 하나만 둔다.
// 꺼진 primary는 회색으로 채우고(디자인 시스템) 글자는 또렷하게 둔다(다크 7.4:1, 휴대폰 아래 바에서 흐려 보이지 않게 -327). 보조 · 조용한 · 위험 · soft 버튼은 제 모양을 둔 채 흐리게 해
// 누를 수 있는 버튼보다 눈에 띄지 않게 한다 (고르는 칩의 disabled:opacity-60과 같음, docs/screens.md 5장 35번)
const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-button border text-label font-semibold whitespace-nowrap transition-colors select-none disabled:cursor-not-allowed [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        primary:
          'border-transparent bg-primary text-primary-foreground hover:bg-primary-hover active:bg-primary-active disabled:bg-disabled disabled:text-disabled-primary-text',
        secondary:
          'border-input bg-background text-foreground hover:bg-secondary disabled:opacity-60 disabled:hover:bg-background',
        quiet:
          'border-transparent bg-transparent text-muted-foreground hover:bg-accent disabled:opacity-60 disabled:hover:bg-transparent',
        danger:
          'border-danger bg-background text-danger hover:bg-danger-bg disabled:opacity-60 disabled:hover:bg-background',
        // 확인 창의 할 일 글자 버튼(테두리 없이 색 글자). 다시 할 수 있는 일은 파랑, 되돌릴 수 없는 일은 빨강 (docs/ui-rules.md 2.11, S15P31D110-380)
        'quiet-primary':
          'border-transparent bg-transparent text-primary hover:bg-accent disabled:opacity-60 disabled:hover:bg-transparent',
        // 잠기면 빨강을 빼고 흐린 회색으로 둔다. 흐린 분홍은 다크 바탕에서 탁한 보라빛으로 보였다 (2026-11-12 민석, 안 B)
        'quiet-danger':
          'border-transparent bg-transparent text-danger hover:bg-danger-bg disabled:text-muted-foreground disabled:opacity-60 disabled:hover:bg-transparent',
        // 카드 안 보조 행동: 테두리 없이 옅은 파란 바탕 (아이콘 버튼의 hover 바탕과 같은 색)
        soft: 'border-transparent bg-accent text-accent-foreground hover:bg-accent/70 disabled:opacity-60 disabled:hover:bg-accent',
      },
      size: {
        // 44px · 좌우 18px(좁으면 16px). 더 두꺼우면 화면이 무거워 보인다 (S15P31D110-344)
        default: 'min-h-11 px-4.5 py-2.5 max-md:px-4',
        // 카드 안 보조 행동(예: 다시 시도). 보이는 높이는 36px, 누르는 영역은 위아래로 4px씩 넓혀 44px를 지킨다.
        // ::after는 테두리(1px) 안쪽 기준이라 5px씩 뺀다
        sm: 'relative min-h-9 px-4 py-1.5 after:absolute after:inset-x-0 after:-inset-y-1.25',
        // 줄 안의 가벼운 행동(파일 칸 아래 '제작 조건 고르기', 미리보기 아래 줄 '도면 · 사양서 첨부'). 보이는 높이 32px · 글자 12px(text-caption),
        // 누르는 영역은 위아래로 7px씩 넓혀 44px를 지킨다 (S15P31D110-380)
        xs: 'relative min-h-8 px-3 py-1 text-caption after:absolute after:inset-x-0 after:-inset-y-1.75',
        // 아이콘만 있는 버튼은 40px로 보이고, 실제 누르는 영역은 44px 이상(::after는 테두리 안쪽 기준이라 3px씩). aria-label로 이름을 붙인다
        icon: 'relative size-10 after:absolute after:-inset-0.75',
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

/**
 * 폼 안에서 실수로 제출되지 않도록 type 기본값은 'button'. 제출 버튼은 type="submit"을 준다.
 * 키보드로 누른 버튼이 처리 중에 꺼졌다 다시 켜지면 포커스를 되돌린다(useFocusBackAfterOff)
 */
function Button({
  className,
  variant = 'secondary',
  size = 'default',
  type = 'button',
  loading = false,
  loadingText,
  disabled,
  children,
  ref,
  ...props
}: ButtonProps) {
  const off = Boolean(disabled || loading);
  const buttonRef = useFocusBackAfterOff(off);
  const setRef = React.useCallback(
    (node: HTMLButtonElement | null) => {
      buttonRef.current = node;
      assignRef(ref, node);
    },
    [buttonRef, ref],
  );

  return (
    <button
      ref={setRef}
      type={type}
      data-slot="button"
      data-variant={variant}
      data-size={size}
      disabled={off}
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

/**
 * 포커스가 있던 버튼이 꺼지면(처리 중 · disabled) 브라우저는 포커스를 문서(body)로 뺀다. 키보드 · 화면 읽기 프로그램 사용자는
 * 실패한 뒤 어디에 있는지 잃는다. 꺼질 때 포커스가 이 버튼에 있었으면, 다시 켜질 때 포커스가 아무 데도 없거나
 * 이 버튼을 감싼 곳(대화상자 틀)으로 빠져 있을 때만 이 버튼으로 되돌린다. 그사이 고객이 옮긴 포커스는 빼앗지 않는다.
 * 꺼진 직후에는 브라우저가 아직 이 버튼을 포커스로 두므로(blur 없이 다음 그리기에서 뺀다) 그때 확인한다
 */
function useFocusBackAfterOff(off: boolean) {
  const buttonRef = React.useRef<HTMLButtonElement | null>(null);
  const hadFocus = React.useRef(false);

  React.useLayoutEffect(() => {
    const button = buttonRef.current;
    if (!button) return;
    const doc = button.ownerDocument;
    if (off) {
      hadFocus.current = doc.activeElement === button;
      return;
    }
    if (!hadFocus.current) return;
    hadFocus.current = false;
    const active = doc.activeElement;
    const lost =
      !active ||
      active === doc.body ||
      active === button ||
      active.contains(button);
    if (lost) button.focus();
  }, [off]);

  return buttonRef;
}

/** 밖에서 받은 ref(함수 · 객체)에도 같은 요소를 넘긴다 */
function assignRef<T>(ref: React.Ref<T> | undefined, node: T | null) {
  if (typeof ref === 'function') ref(node);
  else if (ref) ref.current = node;
}

export { Button, buttonVariants };
