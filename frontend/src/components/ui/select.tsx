'use client';

import * as React from 'react';
import { Select as SelectPrimitive } from 'radix-ui';
import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { controlClassName, useFieldControl } from './field';

/*
 * 디자인 시스템 모양의 선택 상자. 브라우저 · OS 기본 목록 대신 카드 색 목록이 칸 바로 아래에 열린다.
 * 키보드: Enter · Space · 위아래 화살표로 열고, 위아래 · Home · End로 옮기고, Enter로 고르고, Esc로 닫는다.
 * 닫으면 열기 칸으로 포커스가 돌아온다.
 * Item의 value는 빈 문자열('')을 쓸 수 없다. '전체'처럼 조건 없음은 따로 정한 값으로 넣는다
 */

/**
 * 열기 칸과 목록이 함께 보는 값. 목록이 닫힐 때 포커스를 돌려보낼 열기 칸과,
 * 마지막으로 마우스 · 손가락으로 다뤘는지(그러면 돌아온 열기 칸에 포커스 링을 그리지 않는다)
 */
type SelectFocus = { trigger: HTMLButtonElement | null; byPointer: boolean };

const SelectFocusContext =
  React.createContext<React.RefObject<SelectFocus> | null>(null);

// 브라우저가 이 포커스에 포커스 링을 그리지 않게 한다. focusVisible을 모르는 브라우저는 링이 보인다
const POINTER_FOCUS: FocusOptions & { focusVisible?: boolean } = {
  preventScroll: true,
  focusVisible: false,
};

/** 목록의 data-input 값. 마우스 · 손가락이면 pointer, 아니면 keyboard */
const inputMode = (byPointer: boolean | undefined) =>
  byPointer ? 'pointer' : 'keyboard';

function Select(props: React.ComponentProps<typeof SelectPrimitive.Root>) {
  // 렌더할 때 읽지 않고 이벤트에서만 바꾸는 값이라 상태 대신 ref로 둔다
  const focusRef = React.useRef<SelectFocus>({
    trigger: null,
    byPointer: false,
  });

  return (
    <SelectFocusContext value={focusRef}>
      <SelectPrimitive.Root {...props} />
    </SelectFocusContext>
  );
}

/** 고른 항목의 글자를 보여 준다. 길면 한 줄로 줄인다 */
function SelectValue({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Value>) {
  return (
    <SelectPrimitive.Value
      data-slot="select-value"
      className={cn('min-w-0 truncate', className)}
      {...props}
    />
  );
}

/**
 * 열기 칸. 입력 칸과 같은 모양이고, 열려 있으면 테두리가 primary · 화살표가 위로 향한다.
 * 키보드로 다룰 때만 포커스 링이 보인다(마우스로 열고 닫으면 돌아와도 링 없음).
 * Field 안이면 id · aria-describedby · aria-invalid를 받는다. id는 Field가 정하므로 Field 안에서는 주지 않는다(줘도 바뀐다)
 */
function SelectTrigger({
  className,
  children,
  ref,
  onPointerDown,
  onKeyDown,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Trigger>) {
  const controlProps = useFieldControl(props);
  const focusRef = React.useContext(SelectFocusContext);
  // 렌더마다 새 함수면 Radix가 열기 칸을 떼었다 다시 붙이며 상태를 바꾸므로 고정한다
  const setRef = React.useCallback(
    (node: HTMLButtonElement | null) => {
      if (focusRef) focusRef.current.trigger = node;
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    },
    [focusRef, ref],
  );

  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      className={cn(
        controlClassName,
        'group flex cursor-pointer items-center justify-between gap-2 text-left data-open:border-primary data-placeholder:text-muted-foreground',
        className,
      )}
      {...controlProps}
      ref={setRef}
      onPointerDown={(event) => {
        if (focusRef) focusRef.current.byPointer = true;
        onPointerDown?.(event);
      }}
      onKeyDown={(event) => {
        if (focusRef) focusRef.current.byPointer = false;
        onKeyDown?.(event);
      }}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <ChevronDownIcon
          className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
          aria-hidden="true"
          data-slot="select-icon"
        />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

// 칸 아래로 열고(자리가 모자라면 위로) 휴대폰에서도 화면 가장자리에서 16px 안쪽에 둔다.
// position은 popper로 고정한다. item-aligned는 고른 항목이 칸 자리에 겹쳐 열려 칸이 가려진다
type SelectContentProps = Omit<
  React.ComponentProps<typeof SelectPrimitive.Content>,
  'position'
>;

/**
 * 목록. 칸과 같은 너비로 6px 아래에 열리고, 화면보다 길면 안에서 스크롤된다.
 * 마지막 조작이 키보드인지 마우스 · 손가락인지 data-input에 둔다. 브라우저는 목록 안 포커스를 마우스로 짚어도
 * :focus-visible로 보므로, 항목의 포커스 선은 이 값으로 키보드일 때만 보인다
 */
function SelectContent({
  className,
  children,
  sideOffset = 6,
  collisionPadding = 16,
  ref,
  onKeyDown,
  onPointerDown,
  onPointerMove,
  onPointerDownOutside,
  onCloseAutoFocus,
  ...props
}: SelectContentProps) {
  const focusRef = React.useContext(SelectFocusContext);
  // 열릴 때는 열기 칸을 다룬 방식을 따른다
  const setRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      if (node) node.dataset.input = inputMode(focusRef?.current.byPointer);
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    },
    [focusRef, ref],
  );

  // Radix는 닫을 때 열기 칸에 포커스를 그냥 돌려보내, 마우스로 열고 바깥(열기 칸 포함)을 눌러 닫아도 브라우저가 링을 그린다.
  // 마지막 조작이 마우스 · 손가락이면 링 없이 돌려보낸다
  function handleCloseAutoFocus(event: Event) {
    onCloseAutoFocus?.(event);
    const focus = focusRef?.current;
    const trigger = focus?.trigger;
    if (event.defaultPrevented || !focus?.byPointer || !trigger?.isConnected) {
      return;
    }
    event.preventDefault();
    trigger.focus(POINTER_FOCUS);
  }

  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        data-slot="select-content"
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          'relative z-50 max-h-(--radix-select-content-available-height) w-(--radix-select-trigger-width) origin-(--radix-select-content-transform-origin) overflow-hidden rounded-card border border-border bg-popover text-popover-foreground shadow-dialog data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95',
          className,
        )}
        {...props}
        ref={setRef}
        // 타입에서 빼도 펼친 props로는 들어올 수 있어 마지막에 고정한다
        position="popper"
        onKeyDown={(event) => {
          if (focusRef) focusRef.current.byPointer = false;
          event.currentTarget.dataset.input = inputMode(false);
          onKeyDown?.(event);
        }}
        onPointerDown={(event) => {
          if (focusRef) focusRef.current.byPointer = true;
          onPointerDown?.(event);
        }}
        onPointerMove={(event) => {
          if (focusRef) focusRef.current.byPointer = true;
          event.currentTarget.dataset.input = inputMode(true);
          onPointerMove?.(event);
        }}
        onPointerDownOutside={(event) => {
          if (focusRef) focusRef.current.byPointer = true;
          onPointerDownOutside?.(event);
        }}
        onCloseAutoFocus={handleCloseAutoFocus}
      >
        <SelectScrollButton direction="up" />
        <SelectPrimitive.Viewport data-slot="select-viewport" className="p-1.5">
          {children}
        </SelectPrimitive.Viewport>
        <SelectScrollButton direction="down" />
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}

/**
 * 항목. 높이 44px 이상이고, 마우스 · 키보드로 짚은 항목은 옅은 바탕,
 * 고른 항목은 파란 바탕 · 굵은 글자 · 오른쪽 체크로 색 말고도 구분한다.
 * 옅은 바탕은 목록 바탕과 거의 같아 키보드로 옮긴 항목은 안쪽에 포커스 선(전역 :focus-visible)을 더 긋는다.
 * 목록 밖으로 그리면 옆 항목 · 목록 가장자리에 가려져 안쪽으로 당기고, 마우스 · 손가락으로 짚을 때는 긋지 않는다
 * (SelectContent의 data-input, docs/ui-rules.md 2.10 · 10.1)
 */
function SelectItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        // 모서리는 목록(card 16px)에서 안쪽 여백 6px를 뺀 10px라 목록 모서리와 나란하다
        'relative flex min-h-11 w-full cursor-pointer items-center rounded-[calc(var(--radius-card)_-_6px)] py-2.5 pr-10 pl-3 text-body select-none focus-visible:-outline-offset-2 in-data-[input=pointer]:outline-none data-disabled:pointer-events-none data-disabled:text-disabled-text data-[state=checked]:bg-accent data-[state=checked]:font-semibold data-[state=checked]:text-accent-foreground data-[state=unchecked]:data-highlighted:bg-secondary',
        className,
      )}
      {...props}
    >
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator className="absolute right-3 flex items-center">
        <CheckIcon className="size-4" aria-hidden="true" />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  );
}

/** 목록이 화면보다 길 때 위 · 아래에 더 있다는 화살표. 스크롤할 것이 없으면 그리지 않는다 */
function SelectScrollButton({
  direction,
}: Readonly<{ direction: 'up' | 'down' }>) {
  const Button =
    direction === 'up'
      ? SelectPrimitive.ScrollUpButton
      : SelectPrimitive.ScrollDownButton;
  const Icon = direction === 'up' ? ChevronUpIcon : ChevronDownIcon;

  return (
    <Button
      data-slot={`select-scroll-${direction}-button`}
      className="flex cursor-default items-center justify-center py-1 text-muted-foreground"
    >
      <Icon className="size-4" aria-hidden="true" />
    </Button>
  );
}

export { Select, SelectContent, SelectItem, SelectTrigger, SelectValue };
