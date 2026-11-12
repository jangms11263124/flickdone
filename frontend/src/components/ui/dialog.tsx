'use client';

import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { XIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from './button';

/*
 * 디자인 시스템 Dialog 계약: 폭 500px(휴대폰은 좌우 16px 여백), 안쪽 여백 32px(휴대폰 24px),
 * rounded-dialog · shadow-dialog, 뒤 화면은 bg-scrim으로 덮는다.
 * 열려 있는 동안 Radix가 Tab을 대화상자 안에 가두고 뒤 화면의 스크롤 · 포인터 · 읽기를 막는다
 */

// 항상 모달이다. Content가 Overlay 안에 있어 modal={false}면 Overlay와 함께 내용도 그려지지 않는다.
// 타입에서 빼도 펼친 props로는 들어올 수 있어 마지막에 고정한다
function Dialog(
  props: Omit<React.ComponentProps<typeof DialogPrimitive.Root>, 'modal'>,
) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} modal />;
}

function DialogTrigger(
  props: React.ComponentProps<typeof DialogPrimitive.Trigger>,
) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogClose(
  props: React.ComponentProps<typeof DialogPrimitive.Close>,
) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

const dialogContentVariants = cva(
  'flex max-h-full w-full flex-col overflow-hidden rounded-dialog bg-background text-foreground shadow-dialog outline-none data-open:animate-in data-open:zoom-in-95 data-closed:animate-out data-closed:zoom-out-95',
  {
    variants: {
      size: {
        default: 'max-w-125',
        // 05-2 재질 · 후공정처럼 카드를 여러 열로 보여 줄 때
        wide: 'max-w-content',
        // 확인 창: 묻는 말과 글자 버튼 둘. 좁고 안쪽 여백이 작다 (docs/ui-rules.md 2.11, S15P31D110-380)
        confirm: 'max-w-100',
      },
    },
    defaultVariants: {
      size: 'default',
    },
  },
);

// forceMount는 받지 않는다. 닫힌 채 남기면 Overlay도 남아 뒤 화면의 스크롤 · 누르기 · 읽기가 막힌다
type DialogSize = NonNullable<
  VariantProps<typeof dialogContentVariants>['size']
>;
// 머리 · 본문 · 아래 줄이 창 크기에 맞는 안쪽 여백을 고르게 한다
const DialogSizeContext = React.createContext<DialogSize>('default');

type DialogContentProps = Omit<
  React.ComponentProps<typeof DialogPrimitive.Content>,
  'forceMount'
> &
  VariantProps<typeof dialogContentVariants>;

/**
 * 열면 첫 입력(없으면 첫 버튼)으로 포커스를 옮기고, 닫으면 연 버튼으로 돌려보낸다.
 * 높이가 화면보다 크면 DialogBody만 스크롤된다
 */
function DialogContent({
  className,
  size,
  onOpenAutoFocus,
  onCloseAutoFocus,
  children,
  ...props
}: DialogContentProps) {
  const openerRef = React.useRef<HTMLElement | null>(null);

  function handleOpenAutoFocus(event: Event) {
    openerRef.current = focusedElement();
    onOpenAutoFocus?.(event);
    if (event.defaultPrevented) return;
    if (
      event.currentTarget instanceof HTMLElement &&
      focusFirstControl(event.currentTarget)
    ) {
      event.preventDefault();
    }
  }

  // Radix는 DialogTrigger로만 돌려보낸다. 상태(open)로 연 경우도 열기 전 포커스로 돌려보낸다
  function handleCloseAutoFocus(event: Event) {
    const opener = openerRef.current;
    openerRef.current = null;
    onCloseAutoFocus?.(event);
    if (event.defaultPrevented || !opener?.isConnected) return;
    opener.focus();
    if (opener.ownerDocument.activeElement === opener) event.preventDefault();
  }

  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay
        data-slot="dialog-overlay"
        className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0 md:p-8"
      >
        <DialogPrimitive.Content
          data-slot="dialog-content"
          data-size={size ?? 'default'}
          className={cn(dialogContentVariants({ size, className }))}
          onOpenAutoFocus={handleOpenAutoFocus}
          onCloseAutoFocus={handleCloseAutoFocus}
          {...props}
        >
          <DialogSizeContext.Provider value={size ?? 'default'}>
            {children}
          </DialogSizeContext.Provider>
        </DialogPrimitive.Content>
      </DialogPrimitive.Overlay>
    </DialogPrimitive.Portal>
  );
}

type DialogHeaderProps = React.ComponentProps<'div'> & {
  /** 오른쪽 위 닫기(X) 버튼. 기본으로 보인다 */
  showCloseButton?: boolean;
};

/** 제목 · 설명과 닫기 버튼 */
function DialogHeader({
  className,
  showCloseButton = true,
  children,
  ...props
}: DialogHeaderProps) {
  const confirm = React.useContext(DialogSizeContext) === 'confirm';
  return (
    <div
      data-slot="dialog-header"
      className={cn(
        'flex shrink-0 items-start gap-4',
        confirm
          ? 'px-6 pt-6 pb-2 max-md:px-5 max-md:pt-5'
          : 'px-8 pt-8 pb-3 max-md:px-6 max-md:pt-6',
        className,
      )}
      {...props}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-2">{children}</div>
      {showCloseButton && (
        <DialogPrimitive.Close data-slot="dialog-close-button" asChild>
          <Button size="icon" aria-label="닫기">
            <XIcon aria-hidden="true" />
          </Button>
        </DialogPrimitive.Close>
      )}
    </div>
  );
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn('text-section text-foreground', className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn('text-label text-muted-foreground', className)}
      {...props}
    />
  );
}

/** 본문. 대화상자가 화면보다 길어지면 여기만 스크롤되고 제목 · 버튼은 그대로 보인다 */
function DialogBody({ className, ...props }: React.ComponentProps<'div'>) {
  const confirm = React.useContext(DialogSizeContext) === 'confirm';
  return (
    <div
      data-slot="dialog-body"
      className={cn(
        'min-h-0 overflow-y-auto',
        confirm ? 'px-6 py-1 max-md:px-5' : 'px-8 py-2 max-md:px-6',
        className,
      )}
      {...props}
    />
  );
}

type DialogFooterProps = React.ComponentProps<'div'> & {
  /** 본문과 하단 사이 구분선. 본문 여백 안쪽에만 긋고 위아래를 16px씩 띄운다(05-2) */
  divider?: boolean;
};

/**
 * 하단 버튼. 넓은 화면에서는 오른쪽에 모이고, 휴대폰(md 미만)에서는 바로 놓인 버튼 · 링크가 줄을 같은 폭으로 나눈다
 * (엄지가 닿는 넓은 누를 곳, -327). 글이 길어 한 줄에 안 들어가면 줄을 바꾼다.
 * 금액 · 안내처럼 버튼이 아닌 것을 함께 두면 그것은 제 폭을 지킨다(05-2 조건 바꾸기).
 * 확인 창(size confirm)은 글자 버튼이라 버튼 글자 끝이 본문 글자 끝에 오게 바깥 여백을 버튼 안쪽 여백만큼 줄인다.
 * 마우스를 올려도 바탕(알약 테두리처럼 보임)을 깔지 않고 밑줄만 긋는다. 키보드 포커스 선은 그대로 둔다 (S15P31D110-380)
 */
function DialogFooter({
  className,
  divider = false,
  ...props
}: DialogFooterProps) {
  const confirm = React.useContext(DialogSizeContext) === 'confirm';
  // 좌우 · 아래는 padding 대신 margin이라 구분선이 본문 여백 안쪽에서 끝난다
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        'flex shrink-0 flex-wrap items-center justify-end max-md:[&>:is(a,button)]:flex-1',
        confirm
          ? 'mx-1.5 mb-3 gap-1 pt-3 max-md:mx-1 max-md:mb-2 [&>:is(a,button)]:underline-offset-4 [&>:is(a,button)]:hover:bg-transparent [&>:is(a,button):not(:disabled)]:hover:underline'
          : 'mx-8 mb-8 gap-3 pt-4 max-md:mx-6 max-md:mb-6',
        divider && 'mt-2 border-t',
        className,
      )}
      {...props}
    />
  );
}

/** 지금 포커스된 요소. 아무 데도 없으면(body) null */
function focusedElement(): HTMLElement | null {
  const active = document.activeElement;
  return active instanceof HTMLElement && active !== document.body
    ? active
    : null;
}

// 첫 입력을 먼저 찾고, 없으면 첫 버튼(Tab으로 갈 수 있는 요소). 링크는 Radix처럼 건너뛴다
const AUTOFOCUS_ORDER = [
  'input:not([type="hidden"]), select, textarea',
  'button, [tabindex]',
];

/** 머리의 닫기(X) 버튼을 빼고 첫 입력이나 첫 버튼으로 포커스를 옮긴다. 옮겼으면 true */
function focusFirstControl(container: HTMLElement): boolean {
  // 라디오 묶음은 Tab처럼 선택된 항목으로 간다
  const checkedRadioNames = new Set(
    Array.from(
      container.querySelectorAll<HTMLInputElement>(
        'input[type="radio"]:checked',
      ),
      (radio) => radio.name,
    ),
  );

  return AUTOFOCUS_ORDER.some((selector) =>
    Array.from(container.querySelectorAll<HTMLElement>(selector)).some(
      (element) => {
        if (
          element.tabIndex < 0 ||
          element.matches('[data-slot="dialog-close-button"]') ||
          (element instanceof HTMLInputElement &&
            element.type === 'radio' &&
            element.name !== '' &&
            !element.checked &&
            checkedRadioNames.has(element.name))
        ) {
          return false;
        }
        // 숨겨졌거나 disabled면 포커스가 옮겨지지 않으니 다음 후보로 넘어간다
        element.focus();
        if (element.ownerDocument.activeElement !== element) return false;
        // Radix처럼 입력란의 값은 전체 선택해 바로 고쳐 쓸 수 있게 한다
        if (element instanceof HTMLInputElement) element.select();
        return true;
      },
    ),
  );
}

export {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
};
