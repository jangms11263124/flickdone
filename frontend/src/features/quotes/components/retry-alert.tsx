import { useLayoutEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { refocusWithin } from '@/lib/focus';

/**
 * 다시 할 수 있는 오류(02 재질 · 후처리 목록 실패, 02 견적 만들기 실패, 02 AI 대화 글 해석 실패, 05-2 재질 목록 실패).
 * 빨간 상자 없이 빨간 문구와 그 옆 옅은 파랑 작은 버튼을 둔다. 파일 카드 아랫줄과 같은 모양이다:
 * 좁으면 문구가 먼저 줄을 바꾸고, 그래도 모자라면 버튼만 아래로 내린다 (docs/ui-rules.md 2.3 · 7.1).
 * 알리기만 하는 오류(로그인 실패 · 저장 실패)는 빨간 상자(bg-danger-bg)로 둔다
 */
export function RetryAlert({
  message,
  actionLabel,
  onRetry,
  disabled = false,
  announce = true,
  autoFocus = false,
}: Readonly<{
  message: string;
  actionLabel: string;
  onRetry: () => void;
  /** 화면이 잠긴 동안(02 AI가 읽는 중 등) 버튼만 끈다 */
  disabled?: boolean;
  /**
   * 나타날 때 화면 읽기 프로그램이 바로 읽게 한다(role=alert). 이미 새 줄을 읽어 주는 곳(대화 목록 role=log) 안에서는
   * 두 번 읽히지 않게 끈다
   */
  announce?: boolean;
  /** 누른 버튼 대신 이 안내가 나타나면(02 견적 만들기 실패) '다시 시도'로 포커스를 옮긴다 */
  autoFocus?: boolean;
}>) {
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  // 다시 하면 이 안내가 사라져 누른 버튼의 포커스도 사라진다. 사라지는 순간 포커스가 버튼에 있었으면
  // 안내가 있던 자리(부모)에 다시 생기는 첫 누를 곳으로 옮긴다 (docs/ui-rules.md 10.2).
  // 정리 함수는 DOM에서 빼기 전에 돌아 그때는 아직 버튼에 포커스가 있다
  useLayoutEffect(() => {
    const root = rootRef.current;
    const button = buttonRef.current;
    if (!root || !button) return;
    return () => {
      if (button.ownerDocument.activeElement !== button) return;
      // 이 안내만 감싼 칸은 함께 비거나 사라지므로, 다른 것이 있는 칸까지 올라간다
      let anchor = root.parentElement;
      let after = root.previousElementSibling;
      while (anchor?.childElementCount === 1 && anchor.parentElement) {
        after = anchor.previousElementSibling;
        anchor = anchor.parentElement;
      }
      if (anchor) refocusWithin(anchor, after);
    };
  }, []);
  return (
    <div
      ref={rootRef}
      role={announce ? 'alert' : undefined}
      className="flex flex-wrap items-center gap-x-3 gap-y-2"
    >
      <p className="min-w-0 grow basis-40 text-label text-danger">
        <Sentences text={message} />
      </p>
      <Button
        ref={buttonRef}
        variant="soft"
        size="sm"
        className="ml-auto"
        onClick={onRetry}
        disabled={disabled}
        autoFocus={autoFocus}
      >
        {actionLabel}
      </Button>
    </div>
  );
}
