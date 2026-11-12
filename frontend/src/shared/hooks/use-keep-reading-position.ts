'use client';

import { useCallback, useLayoutEffect, useRef } from 'react';
import {
  readingPosition,
  restoreReadingPosition,
  type ReadingPosition,
} from '@/lib/reading-position';

/**
 * 서버 신호로 다시 그릴 때 읽던 곳을 지킨다 (docs/ui-rules.md 5.11).
 * 화면을 바꾸기 바로 앞에 돌려준 함수(remember)로 container 안의 읽던 글을 기억하면, changed가 바뀐 렌더를 그린 뒤 그 글을 같은 화면 위치로 되돌린다.
 * 기억하지 않은 렌더는 건드리지 않는다
 */
export function useKeepReadingPosition(changed: unknown) {
  const pending = useRef<ReadingPosition | null>(null);
  useLayoutEffect(() => {
    const position = pending.current;
    pending.current = null;
    restoreReadingPosition(position);
  }, [changed]);
  return useCallback((container: ParentNode | null) => {
    pending.current = container ? readingPosition(container) : null;
  }, []);
}
