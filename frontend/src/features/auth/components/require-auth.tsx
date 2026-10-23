'use client';

import { useEffect, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useSessionStore } from '../stores/session-store';
import type { UserRole } from '../types/session';
import { homePathFor, loginHref } from '../utils/login-redirect';

type RequireAuthProps = {
  children: ReactNode;
  /** 들어올 수 있는 역할. 비우면 로그인만 확인. 예: 고객 화면 `['CUSTOMER']`, 백오피스 `['OPERATOR', 'ADMIN']` */
  roles?: readonly UserRole[];
};

/**
 * 로그인이 필요한 화면을 감싼다. 비회원이면 `/login?next=<지금 주소>`로,
 * 역할이 맞지 않으면 그 역할의 기본 화면으로 보낸다. 로그인 상태를 되살리는 중에는 아무것도 그리지 않는다.
 */
export function RequireAuth({ children, roles }: RequireAuthProps) {
  const status = useSessionStore((state) => state.status);
  const user = useSessionStore((state) => state.user);
  const router = useRouter();
  const roleAllowed = !roles || (user !== null && roles.includes(user.role));

  useEffect(() => {
    if (status === 'guest') {
      const { pathname, search } = globalThis.location;
      router.replace(loginHref(`${pathname}${search}`));
    } else if (status === 'authenticated' && user && !roleAllowed) {
      router.replace(homePathFor(user.role));
    }
  }, [status, user, roleAllowed, router]);

  return status === 'authenticated' && roleAllowed ? children : null;
}
