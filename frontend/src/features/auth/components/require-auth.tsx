'use client';

import { useEffect, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useSessionStore } from '../stores/session-store';
import { loginHref } from '../utils/login-redirect';

/**
 * 로그인이 필요한 화면을 감싼다. 비회원이면 `/login?next=<지금 주소>`로 보내고,
 * 로그인 상태를 되살리는 중에는 아무것도 그리지 않는다.
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const status = useSessionStore((state) => state.status);
  const router = useRouter();

  useEffect(() => {
    if (status === 'guest') {
      const { pathname, search } = window.location;
      router.replace(loginHref(`${pathname}${search}`));
    }
  }, [status, router]);

  return status === 'authenticated' ? children : null;
}
