'use client';

import type { KeyboardEvent, ReactNode } from 'react';
import { Button } from '@/components/ui/button';

const HOLD_KEYS = new Set([' ', 'Enter']);

/**
 * 누르고 있는 동안만 켜지는 단추 (말로 만들기 결과 '누르고 있으면 처음 모양', S15P31D110-234 B안 · 236).
 * 마우스 · 손가락은 누르는 동안, 키보드는 Space · Enter를 누르는 동안 켜진다. 떼거나 손가락이 벗어나거나
 * 포커스를 잃으면 끈다. 휴대폰에서 길게 눌러도 글자 고르기 · 메뉴가 뜨지 않게 막는다
 */
export function HoldButton({
  holding,
  onHoldChange,
  children,
}: Readonly<{
  /** 지금 누르고 있는지. 부르는 쪽이 들고 있어 고른 모양이 바뀌면 함께 놓인다 */
  holding: boolean;
  onHoldChange: (holding: boolean) => void;
  children: ReactNode;
}>) {
  const set = (next: boolean) => {
    if (next !== holding) onHoldChange(next);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (!HOLD_KEYS.has(event.key)) return;
    event.preventDefault();
    if (!event.repeat) set(true);
  };
  const onKeyUp = (event: KeyboardEvent) => {
    if (HOLD_KEYS.has(event.key)) set(false);
  };
  return (
    <Button
      variant="secondary"
      size="sm"
      aria-pressed={holding}
      onPointerDown={(event) => {
        // 손가락이 단추 밖으로 나가도 뗄 때까지 받는다
        event.currentTarget.setPointerCapture?.(event.pointerId);
        set(true);
      }}
      onPointerUp={() => set(false)}
      onPointerCancel={() => set(false)}
      onLostPointerCapture={() => set(false)}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onBlur={() => set(false)}
      onContextMenu={(event) => event.preventDefault()}
      className="touch-none select-none [-webkit-touch-callout:none]"
    >
      {children}
    </Button>
  );
}
