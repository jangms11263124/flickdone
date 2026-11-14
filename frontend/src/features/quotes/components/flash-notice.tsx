'use client';

import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';

/** 잠깐 띄우는 안내가 머무는 시간 */
const FLASH_MS = 3000;

/**
 * 잠깐 띄웠다가 없애는 안내 (2차 QA 묶음 ④ 7번 '말로 만든 모델을 확정해주세요').
 * 같은 안내를 다시 띄우면 시간을 처음부터 다시 잰다
 */
export function useFlashNotice(ms = FLASH_MS) {
  const [text, setText] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const show = (next: string) => {
    if (timer.current) clearTimeout(timer.current);
    setText(next);
    timer.current = setTimeout(() => {
      timer.current = null;
      setText(null);
    }, ms);
  };
  return { text, show };
}

/**
 * 화면 한가운데에 잠깐 뜨는 안내. 아래쪽 버튼('제작 조건 고르기')이나 제목 줄을 가리지 않게 가운데에 둔다. 화면 읽기 프로그램이 바뀐 글을 읽도록 상태 영역은 늘 그려 두고 글만 바꾼다
 * (docs/ui-rules.md 10.4). 누르는 것이 없어 포커스를 옮기지 않는다
 */
export function FlashNotice({ text }: Readonly<{ text: string | null }>) {
  return (
    <p
      role="status"
      className={cn(
        text
          ? 'fixed top-1/2 left-1/2 z-50 max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground px-4 py-2.5 text-center text-label font-semibold text-background shadow-dialog'
          : 'sr-only',
      )}
    >
      {text}
    </p>
  );
}
