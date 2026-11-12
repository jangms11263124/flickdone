'use client';

import { Fragment, useLayoutEffect, useState, type ReactNode } from 'react';

/**
 * 다른 화면에 갔다가 돌아오면 안을 처음 상태로 다시 그린다.
 * cacheComponents라 떠난 화면은 숨은 채(Activity) 상태가 남아, 돌아오면 올리던 파일 · 쓰던 글이 그대로 보였다.
 * useLayoutEffect의 정리 함수는 화면이 숨을 때 돈다(Next 문서 "Preserving UI state"). 그때 키를 바꿔 숨은 채로 새로 그려 둔다
 */
export function FreshOnReturn({ children }: Readonly<{ children: ReactNode }>) {
  const [round, setRound] = useState(0);
  useLayoutEffect(() => () => setRound((value) => value + 1), []);
  return <Fragment key={round}>{children}</Fragment>;
}
