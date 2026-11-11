'use client';

import type { MouseEvent } from 'react';
import { MAIN_CONTENT_ID } from './main-content-id';

/**
 * 머리글을 건너뛰고 본문(main)으로 가는 링크. 첫 Tab에만 보이고 평소에는 화면 읽기 프로그램에만 있다 (docs/ui-rules.md 10.6).
 * 주소에 #main-content를 남기지 않게 누르면 본문에 바로 포커스를 주고, 다음 Tab은 본문 안 첫 누를 곳으로 간다.
 * 본문은 이때만 tabindex -1을 받는다. 늘 두면 본문 빈 곳을 누를 때마다 본문이 포커스를 받아 다음 Tab이 맨 위로 돌아간다
 */
export function SkipLink() {
  const skip = (event: MouseEvent<HTMLAnchorElement>) => {
    const main = document.getElementById(MAIN_CONTENT_ID);
    if (!main) return;
    event.preventDefault();
    main.setAttribute('tabindex', '-1');
    main.addEventListener('blur', () => main.removeAttribute('tabindex'), {
      once: true,
    });
    main.focus();
  };
  return (
    <a
      href={`#${MAIN_CONTENT_ID}`}
      onClick={skip}
      // not-sr-only가 안쪽 여백을 0으로 되돌려 여백은 포커스 때 다시 준다
      className="sr-only rounded-button border border-input bg-background text-label font-bold text-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-4 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:px-4 focus:whitespace-nowrap md:focus:top-2.5 md:focus:left-8"
    >
      본문으로 바로가기
    </a>
  );
}
