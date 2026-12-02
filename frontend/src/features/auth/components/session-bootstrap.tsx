'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { restoreSession, switchSessionAudience } from '../stores/session-store';
import { audienceForPath } from '../utils/login-redirect';

const FIRST_RETRY_MS = 2_000;
const MAX_RETRY_MS = 30_000;

/**
 * 앱을 열 때 로그인 상태를 되살린다. 루트 레이아웃에 한 번만 둔다.
 * 백엔드 재시작 같은 일시 오류면 loading으로 둔 채 간격을 늘려 다시 시도하고, 네트워크가 돌아오면 바로 시도한다.
 * 고객 화면과 백오피스(/backoffice)는 로그인을 따로 둔다(관리자 창 · 고객 창 동시 로그인). 주소로 쪽을 정하고,
 * 클라이언트 이동으로 쪽을 넘어가면 그쪽 쿠키로 다시 되살린다 (lib/api/auth-audience.ts)
 */
export function SessionBootstrap() {
  const audience = audienceForPath(usePathname());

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

    // 처음 열 때는 기본(고객)과 다르면, 이동 중에는 쪽이 바뀌었으면 그쪽 로그인을 되살린다
    switchSessionAudience(audience);
    attempt();
    globalThis.addEventListener('online', retryNow);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      globalThis.removeEventListener('online', retryNow);
    };
  }, [audience]);
  return null;
}
