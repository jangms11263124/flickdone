'use client';

import { Fragment, useEffect, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useSessionStore } from '../stores/session-store';
import type { UserRole } from '../types/session';
import { homePathFor, loginHref } from '../utils/login-redirect';

type RequireAuthProps = {
  children: ReactNode;
  /** 들어올 수 있는 역할. 비우면 로그인만 확인. 예: 고객 화면 `['CUSTOMER']`, 백오피스 `['OPERATOR', 'ADMIN']` */
  roles?: readonly UserRole[];
  /** 비회원도 들어올 수 있는 화면 (견적 시작 · 제작 조건 · 견적서, 정의서 3장). 로그인했으면 역할은 그대로 본다 */
  allowGuest?: boolean;
};

/**
 * 로그인이 필요한 화면을 감싼다. 비회원이면 `/login?next=<지금 주소>`로(allowGuest면 그대로 보여 준다),
 * 백오피스 주소면 관리자 로그인 `/backoffice/login?next=<지금 주소>`로 보낸다(loginHref).
 * 역할이 맞지 않으면 그 역할의 기본 화면으로 보낸다. 로그인 상태를 되살리는 중에는 아무것도 그리지 않는다.
 * 보는 사람(비회원 · 회원 id)이 바뀌면 안을 처음부터 다시 그린다. 다른 탭에서 로그아웃하거나 로그인이 만료돼
 * 비회원이 돼도 allowGuest 화면(견적서 등)이 앞 사람이 불러온 자료를 그대로 보이지 않게 한다(숨은 채 남은 화면 포함)
 */
export function RequireAuth({
  children,
  roles,
  allowGuest = false,
}: RequireAuthProps) {
  const status = useSessionStore((state) => state.status);
  const user = useSessionStore((state) => state.user);
  const router = useRouter();
  const roleAllowed = !roles || (user !== null && roles.includes(user.role));
  const viewer = user?.publicId ?? 'guest';

  useEffect(() => {
    if (status === 'guest' && !allowGuest) {
      const { pathname, search } = globalThis.location;
      router.replace(loginHref(`${pathname}${search}`));
    } else if (status === 'authenticated' && user && !roleAllowed) {
      router.replace(homePathFor(user.role));
    }
  }, [status, user, roleAllowed, allowGuest, router]);

  const shown =
    status === 'guest' ? allowGuest : status === 'authenticated' && roleAllowed;
  return shown ? <Fragment key={viewer}>{children}</Fragment> : null;
}
