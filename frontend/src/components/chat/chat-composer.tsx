'use client';

import { useId, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import {
  ArrowUp,
  CircleAlert,
  CornerDownLeft,
  LoaderCircle,
} from 'lucide-react';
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
  /**
   * 보내지 못한 까닭 (예: 말로 만들기 답이 너무 김). 입력 칸 아래 빨간 글로 두고 바로 읽는다.
   * 제출 단계 없이 보내기에서 막혀 포커스가 칸에 그대로 있다 (docs/ui-rules.md 10.4)
   */
  error?: string | null;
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
 * Ctrl+Enter · ⌘+Enter도 보낸다(다른 서비스 습관대로 눌러도 되게, docs/ui-rules.md 2.9).
 * 한글 조합 중 Enter는 글자를 끝내는 키라 보내지 않는다. 휴대폰처럼 Shift가 없는 터치 화면은 Enter가 줄바꿈이고 버튼으로 보낸다.
 * 키보드 화면(마우스)은 보내기 화살표 대신 오른쪽에 Enter 그림 버튼을 둔다(보낼 글이 있으면 진하게, 눌러도 보낸다). 보내는 동안은 그 자리에 도는 표시만 둔다 (S15P31D110-370).
 * 터치 화면의 보내기 버튼은 칸 오른쪽 아래, 보낼 글이 있을 때만 켠다
 */
export function ChatComposer({
  value,
  onValueChange,
  onSend,
  label,
  placeholder,
  hint,
  error,
  keyHint = false,
  disabled = false,
  sending = false,
  maxLength,
  inputRef,
  className,
}: Readonly<ChatComposerProps>) {
  const hintId = useId();
  const errorId = useId();
  const countId = useId();
  const text = value.trim();
  const canSend =
    !disabled &&
    !sending &&
    text.length > 0 &&
    (maxLength === undefined || text.length <= maxLength);
  // 글을 쓰기 시작하면 남은 양을 보인다. 한도가 아주 크면(해석 2만 자) 거의 찼을 때만
  const countLimit =
    maxLength !== undefined &&
    value.length > 0 &&
    (maxLength <= COUNT_ALWAYS_MAX || value.length >= maxLength * 0.8)
      ? maxLength
      : null;
  const showCount = countLimit !== null;
  const atLimit = countLimit !== null && value.length >= countLimit;
  const describedBy =
    [error ? errorId : null, hint ? hintId : null, showCount ? countId : null]
      .filter(Boolean)
      .join(' ') || undefined;

  const send = () => {
    if (canSend) onSend(text);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    if (event.nativeEvent.isComposing) return;
    // 터치 화면의 Enter만 줄바꿈이다. Ctrl · ⌘를 함께 누르면 어디서든 보낸다
    const chord = event.ctrlKey || event.metaKey;
    if (!chord && isTouchScreen()) return;
    event.preventDefault();
    send();
  };

  return (
    <div className={cn('grid gap-2', className)}>
      <div
        className={cn(
          // 바탕은 받침보다 한 단계 밝은 칠한 칸(다크 #323C50)에 옅은 테두리 (S15P31D110-370, 민석이 고른 색).
          // 높이는 한 줄 38px(글 36px + 테두리)로 낮게 둔다. 왼쪽 미리보기 아래 단위 줄과 위 선이 맞는다
          'flex items-end gap-1.5 rounded-card border border-border bg-disabled py-0 pr-1 pl-4 transition-colors',
          // 쓰는 중에도 테두리를 바꾸지 않는다. 깜빡이는 글자 자리(커서)가 쓰는 칸을 알린다 (S15P31D110-370, 민석)
          // 꺼진 칸은 같은 바탕에서 흐리게 둔다
          disabled && 'opacity-60',
          error && 'border-danger',
        )}
      >
        <textarea
          ref={inputRef}
          rows={1}
          value={value}
          onChange={(event) => onValueChange(event.currentTarget.value)}
          onKeyDown={onKeyDown}
          aria-label={label}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          placeholder={placeholder}
          disabled={disabled}
          maxLength={maxLength}
          // 한 줄(20px)과 위아래 여백(8px씩)을 더해 36px. 안 글이 위아래 가운데에 놓인다
          className="field-sizing-content max-h-40 min-h-9 flex-1 resize-none bg-transparent py-2 text-label leading-5 text-foreground placeholder:text-muted-foreground focus-visible:outline-none disabled:cursor-not-allowed"
        />
        {/* 남은 글자 수는 칸 안 오른쪽 아래에 둔다. 칸 밖 줄로 두면 쓰기 시작할 때 입력창이 위로 밀려 올라갔다 */}
        {countLimit !== null && (
          <p
            id={countId}
            className={cn(
              'mb-2 shrink-0 text-caption leading-5 tabular-nums',
              atLimit ? 'text-danger' : 'text-muted-foreground',
            )}
          >
            {value.length.toLocaleString('ko-KR')}/
            {countLimit.toLocaleString('ko-KR')}
            <span className="sr-only">자</span>
          </p>
        )}
        {/* 보내기 버튼 하나. 키보드 화면은 Enter 그림(보낼 글이 있으면 진하게, 눌러도 보낸다),
            터치 화면은 Enter가 줄바꿈이라 파란 화살표로 보인다. 보내는 동안은 도는 표시. 칸 높이를 넘지 않게 32px */}
        <Button
          variant="quiet"
          size="icon-sm"
          aria-label="보내기"
          disabled={!canSend}
          aria-busy={sending || undefined}
          onClick={send}
          className={cn(
            'mb-0.5 disabled:opacity-100',
            canSend ? 'text-foreground' : 'text-muted-foreground/60',
            'pointer-coarse:bg-primary pointer-coarse:text-primary-foreground pointer-coarse:hover:bg-primary-hover pointer-coarse:disabled:bg-disabled pointer-coarse:disabled:text-disabled-primary-text',
          )}
        >
          {sending ? (
            <LoaderCircle className="size-5 animate-spin" aria-hidden="true" />
          ) : (
            <>
              <CornerDownLeft
                className="size-5 pointer-coarse:hidden"
                aria-hidden="true"
              />
              <ArrowUp
                className="hidden size-4 pointer-coarse:block"
                aria-hidden="true"
              />
            </>
          )}
        </Button>
      </div>
      {error && (
        // 색만으로 알리지 않게 아이콘을 붙인다 (Field 오류와 같은 모양)
        <p
          id={errorId}
          role="alert"
          className="flex items-start gap-1.5 text-label text-danger"
        >
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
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

/** 이 한도 이하면(말로 만들기 500자) 쓰기 시작할 때부터 글자 수를 보인다 */
const COUNT_ALWAYS_MAX = 1000;

/** 터치가 주 입력인 화면(휴대폰 · 태블릿). matchMedia가 없으면(테스트) 키보드 화면으로 본다 */
function isTouchScreen() {
  return globalThis.matchMedia?.('(pointer: coarse)').matches ?? false;
}
