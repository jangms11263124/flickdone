'use client';

import { useId } from 'react';
import { cn } from '@/lib/utils';

/**
 * 이름을 보이고 누르면 다른 글을 채우는 예시 (말로 만들기 '크기 바꾸기' → "가장 긴 변을 60mm로 바꿔줘").
 * note는 이름 뒤에 흐리게 붙인다 ('· 시험')
 */
export type NamedExample = {
  label: string;
  text: string;
  note?: string;
};

type ExampleChipsProps = {
  /** 칩 앞 이름 (와이어프레임 '눌러서 채우기' · '이런 것도') */
  label: string;
  /** 글 그대로인 예시는 따옴표로 감싸 보이고, 이름이 있는 예시는 이름만 보인다 */
  examples: readonly (string | NamedExample)[];
  /** 누른 예시 글. 보내지 않고 입력창만 채우는 데 쓴다 */
  onPick: (text: string) => void;
  disabled?: boolean;
  className?: string;
};

/**
 * 눌러서 입력창을 채우는 예시 칩 (와이어프레임 v1.1 02). 02 조건 예시 · 말로 만들기 예시가 같이 쓴다.
 * 테두리 없이 옅은 바탕으로 두어 대화 카드 · 입력창보다 가볍게 보인다 (docs/ui-rules.md 2.16).
 * 투명 테두리는 고대비 모드에서 칩 둘레를 그리려고 남긴다
 */
export function ExampleChips({
  label,
  examples,
  onPick,
  disabled = false,
  className,
}: Readonly<ExampleChipsProps>) {
  const labelId = useId();
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className={cn('flex flex-wrap items-center gap-2', className)}
    >
      {/* 이름은 화면 읽기 프로그램에만 둔다. 보이면 칩 줄 맨 앞을 차지해 둘째 줄과 왼쪽 끝이 어긋난다 (S15P31D110-344) */}
      <span id={labelId} className="sr-only">
        {label}
      </span>
      {examples.map((example) => {
        const named = typeof example === 'string' ? null : example;
        const text = named ? named.text : (example as string);
        return (
          <button
            key={named ? named.label : text}
            type="button"
            disabled={disabled}
            onClick={() => onPick(text)}
            // 보이는 높이 36px, 누르는 영역은 위아래로 넓혀 44px (docs/ui-rules.md 2.4)
            className="relative inline-flex min-h-9 items-center rounded-button border border-transparent bg-secondary px-3.5 text-label after:absolute after:inset-x-0 after:-inset-y-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60"
          >
            {named ? (
              <>
                <span className="text-foreground">{named.label}</span>
                {named.note && <>&nbsp;· {named.note}</>}
              </>
            ) : (
              `“${text}”`
            )}
          </button>
        );
      })}
    </div>
  );
}
