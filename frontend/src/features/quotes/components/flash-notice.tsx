'use client';

import { useEffect, useRef, useState } from 'react';

/** 잠깐 띄우는 안내가 머무는 시간 */
const FLASH_MS = 3000;

/**
 * 잠깐 띄웠다가 없애는 안내 (2차 QA 묶음 ④ 7번 '말로 만든 모델을 확정해주세요'). 글은 '제작 조건 고르기' 옆(UploadNextStep notice)에 둔다.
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
