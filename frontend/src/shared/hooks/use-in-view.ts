'use client';

import { useEffect, useState } from 'react';

/**
 * 요소가 화면(rootMargin만큼 줄인 영역)에 보이는지. 붙일 곳에 첫 값(ref 콜백)을 넘긴다.
 * 요소가 없거나 IntersectionObserver가 없으면(시험 · 오래된 브라우저) 안 보인다고 본다
 */
export function useInView<T extends Element>(
  rootMargin = '0px',
): [(el: T | null) => void, boolean] {
  const [el, setEl] = useState<T | null>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      ([entry]) => setSeen(entry?.isIntersecting ?? false),
      { rootMargin },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [el, rootMargin]);
  return [setEl, el !== null && seen];
}
