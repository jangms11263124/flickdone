'use client';

import { useId, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { ArrowUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

type ChatComposerProps = {
  value: string;
  onValueChange: (value: string) => void;
  /** 앞뒤 공백을 뺀 글. 빈 글은 보내지 않는다 */
  onSend: (text: string) => void;
  /** 입력 칸 이름 (화면 읽기 프로그램용) */
  label: string;
  placeholder?: string;
  /** 입력 칸 아래 작은 안내 */
  hint?: ReactNode;
  /** 입력 칸 아래 'Enter 보내기 · Shift+Enter 줄바꿈'. 키보드 화면에만 보인다 */
  keyHint?: boolean;
  disabled?: boolean;
  /** 보내는 중: 글은 고칠 수 있지만 다시 보내지 못한다 */
  sending?: boolean;
  maxLength?: number;
  /** 예시 칩을 누른 뒤 입력 칸으로 포커스를 옮길 때 쓴다 */
  inputRef?: Ref<HTMLTextAreaElement>;
  className?: string;
};

/**
 * 대화 입력창 (와이어프레임 v1.1 02 탭 아래 입력창). Enter로 보내고 Shift+Enter로 줄을 바꾼다.
 * 한글 조합 중 Enter는 글자를 끝내는 키라 보내지 않는다. 휴대폰처럼 Shift가 없는 터치 화면은 Enter가 줄바꿈이고 버튼으로 보낸다.
 * 보내기 버튼은 칸 오른쪽 아래, 보낼 글이 있을 때만 켠다
 */
export function ChatComposer({
  value,
  onValueChange,
  onSend,
  label,
  placeholder,
  hint,
  keyHint = false,
  disabled = false,
  sending = false,
  maxLength,
  inputRef,
  className,
}: Readonly<ChatComposerProps>) {
  const hintId = useId();
  const text = value.trim();
  const canSend = !disabled && !sending && text.length > 0;

  const send = () => {
    if (canSend) onSend(text);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    if (event.nativeEvent.isComposing || isTouchScreen()) return;
    event.preventDefault();
    send();
  };

  return (
    <div className={cn('grid gap-2', className)}>
      <div
        className={cn(
          'flex items-end gap-2 rounded-card border border-input bg-background py-1.5 pr-1.5 pl-4 transition-colors',
          'has-[textarea:focus-visible]:border-primary has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-offset-2 has-[textarea:focus-visible]:outline-ring',
          disabled && 'border-border bg-secondary',
        )}
      >
        <textarea
          ref={inputRef}
          rows={1}
          value={value}
          onChange={(event) => onValueChange(event.currentTarget.value)}
          onKeyDown={onKeyDown}
          aria-label={label}
          aria-describedby={hint ? hintId : undefined}
          placeholder={placeholder}
          disabled={disabled}
          maxLength={maxLength}
          className="field-sizing-content max-h-40 min-h-11 flex-1 resize-none bg-transparent py-2.5 text-label text-foreground placeholder:text-muted-foreground focus-visible:outline-none disabled:cursor-not-allowed"
        />
        <Button
          variant="primary"
          size="icon"
          aria-label="보내기"
          disabled={!canSend}
          loading={sending}
          onClick={send}
        >
          <ArrowUp aria-hidden="true" />
        </Button>
      </div>
      {keyHint && (
        // 터치 화면은 Enter가 줄바꿈이라 숨긴다. 숨긴 글을 화면 읽기 프로그램이 입력 칸 설명으로 읽지 않게 aria-describedby로 잇지 않는다
        <p className="text-caption text-muted-foreground pointer-coarse:hidden">
          Enter 보내기 · Shift+Enter 줄바꿈
        </p>
      )}
      {hint && (
        <p id={hintId} className="text-caption text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}

/** 터치가 주 입력인 화면(휴대폰 · 태블릿). matchMedia가 없으면(테스트) 키보드 화면으로 본다 */
function isTouchScreen() {
  return globalThis.matchMedia?.('(pointer: coarse)').matches ?? false;
}
