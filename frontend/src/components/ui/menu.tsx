'use client';

import type { ReactNode } from 'react';
import { DropdownMenu as MenuPrimitive } from 'radix-ui';
import { cn } from '@/lib/utils';

export type MenuItem = {
  /** 목록 안에서 겹치지 않는 이름 (React key) */
  id: string;
  label: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
};

/**
 * 누르면 펼치는 행동 목록 (02 모델 칩 '추가 ▾' → 파일 · 말로 만들기, 와이어프레임 v1.1).
 * 목록 모양은 선택 상자 목록(docs/ui-rules.md 2.10)과 같다: 카드 모서리 · 6px 안쪽 여백 · 44px 이상 항목, 짚은 항목은 옅은 바탕.
 * 화살표 키로 옮기고 Enter로 고르며, Esc · 바깥을 누르면 닫고 여는 단추로 포커스를 돌려준다(Radix)
 */
export function Menu({
  trigger,
  items,
  align = 'end',
}: Readonly<{
  /** 여는 단추. Button 하나를 넘긴다 */
  trigger: ReactNode;
  items: readonly MenuItem[];
  align?: 'start' | 'end';
}>) {
  return (
    <MenuPrimitive.Root modal={false}>
      <MenuPrimitive.Trigger asChild>{trigger}</MenuPrimitive.Trigger>
      <MenuPrimitive.Portal>
        <MenuPrimitive.Content
          align={align}
          sideOffset={6}
          collisionPadding={16}
          className="z-50 min-w-40 origin-(--radix-dropdown-menu-content-transform-origin) rounded-card border border-border bg-popover p-1.5 text-popover-foreground shadow-dialog data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95"
        >
          {items.map((item) => (
            <MenuPrimitive.Item
              key={item.id}
              disabled={item.disabled}
              onSelect={item.onSelect}
              className={cn(
                // 모서리는 목록(card 16px)에서 안쪽 여백 6px를 뺀 10px라 목록 모서리와 나란하다
                'flex min-h-11 cursor-pointer items-center rounded-[calc(var(--radius-card)_-_6px)] px-3 py-2.5 text-body outline-none select-none data-disabled:pointer-events-none data-disabled:text-disabled-text data-highlighted:bg-secondary',
              )}
            >
              {item.label}
            </MenuPrimitive.Item>
          ))}
        </MenuPrimitive.Content>
      </MenuPrimitive.Portal>
    </MenuPrimitive.Root>
  );
}
