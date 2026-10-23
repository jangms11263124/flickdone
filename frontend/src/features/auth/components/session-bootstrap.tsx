'use client';

import { useEffect } from 'react';
import { restoreSession } from '../stores/session-store';

const FIRST_RETRY_MS = 2_000;
const MAX_RETRY_MS = 30_000;

/**
 * 앱을 열 때 로그인 상태를 되살린다. 루트 레이아웃에 한 번만 둔다.
 * 백엔드 재시작 같은 일시 오류면 loading으로 둔 채 간격을 늘려 다시 시도하고, 네트워크가 돌아오면 바로 시도한다.
 */
export function SessionBootstrap() {
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = FIRST_RETRY_MS;

    const attempt = () => {
      restoreSession().catch(() => {
        if (cancelled) return;
        timer = setTimeout(attempt, delay);
        delay = Math.min(delay * 2, MAX_RETRY_MS);
      });
    };
    const retryNow = () => {
      clearTimeout(timer);
      delay = FIRST_RETRY_MS;
      attempt();
    };

    attempt();
    globalThis.addEventListener('online', retryNow);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      globalThis.removeEventListener('online', retryNow);
    };
  }, []);
  return null;
}
