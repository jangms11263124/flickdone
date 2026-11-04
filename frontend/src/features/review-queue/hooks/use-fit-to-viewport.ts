'use client';

import { useLayoutEffect, type RefObject } from 'react';

/** 패널이 너무 낮아져 읽을 수 없게 되는 것을 막는 최소 높이 */
const MIN_HEIGHT = 240;

/**
 * 화면 높이 안에 들어가도록 `sticky` 패널의 최대 높이를 정한다.
 * 패널은 헤더·필터 아래(약 200px)에서 시작하므로 `100dvh - 3rem`처럼 고정 값을 주면
 * 스크롤하기 전에는 아래쪽(처리 영역)이 화면 밖에 걸친다. 스크롤로 맞추면 새로고침 때
 * 브라우저가 `load` 뒤에 이전 스크롤 위치(0)를 복원해 덮어쓰므로, 높이로 해결한다.
 *
 * 화면 위쪽 끝에서 패널까지의 거리(스크롤 전에는 필터 아래, 스크롤 뒤에는 sticky `top`)를 재서
 * `화면 높이 - 거리 - 아래 여백`으로 정한다. 아래 여백은 sticky `top`과 같다. 그래서
 * 스크롤 전에도 패널 아래 끝이 화면 안에 있고, 스크롤해 위에 붙으면 화면 높이를 다 쓴다.
 * 조건(`query`)에 맞지 않으면(쌓이는 화면) 높이를 정하지 않는다.
 */
export function useFitToViewport(
  ref: RefObject<HTMLElement | null>,
  query = '(min-width: 1280px)',
) {
  useLayoutEffect(() => {
    const panel = ref.current;
    const media = globalThis.matchMedia?.(query);
    if (!panel || !media) return;
    const fit = () => {
      if (!media.matches) {
        panel.style.maxHeight = '';
        return;
      }
      const gap = Number.parseFloat(getComputedStyle(panel).top) || 0;
      const top = Math.max(panel.getBoundingClientRect().top, gap);
      panel.style.maxHeight = `${Math.max(MIN_HEIGHT, window.innerHeight - top - gap)}px`;
    };
    fit();
    window.addEventListener('scroll', fit, { passive: true });
    window.addEventListener('resize', fit);
    media.addEventListener?.('change', fit);
    // 글꼴·목록이 늦게 채워져 패널 위치가 밀리는 경우를 따라간다
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    observer?.observe(document.documentElement);
    return () => {
      window.removeEventListener('scroll', fit);
      window.removeEventListener('resize', fit);
      media.removeEventListener?.('change', fit);
      observer?.disconnect();
      panel.style.maxHeight = '';
    };
  }, [ref, query]);
}
