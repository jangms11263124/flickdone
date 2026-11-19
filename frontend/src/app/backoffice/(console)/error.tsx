'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button, buttonVariants } from '@/components/ui/button';
import { useSession } from '@/features/auth/hooks/use-session';
import {
  BACKOFFICE_LOGIN_PATH,
  homePathFor,
  loginHref,
} from '@/features/auth/utils/login-redirect';
import { isApiError } from '@/lib/api';

/** 클라이언트 조회에서 전달된 인증·권한 오류와 일반 화면 오류를 구분한다 */
export default function BackofficeError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const router = useRouter();
  const { status, user } = useSession();
  const unauthorized = isApiError(error) && error.status === 401;
  const forbidden = isApiError(error) && error.status === 403;
  // refresh가 성공했는데 재요청만 401이면 세션은 아직 유효할 수 있다.
  // 이때 로그인으로 보내면 로그인 화면의 자동 복귀와 반복하므로 재시도를 제공한다
  const toLogin = unauthorized && status === 'guest';

  useEffect(() => {
    if (toLogin) {
      const { pathname, search } = globalThis.location;
      router.replace(loginHref(`${pathname}${search}`));
    }
  }, [toLogin, router]);

  if (toLogin || (unauthorized && status === 'loading')) return null;
  return (
    <div
      role="alert"
      className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center"
    >
      <p className="text-title font-bold">
        {forbidden
          ? '접근 권한이 없어요'
          : unauthorized
            ? '로그인 상태를 확인하지 못했어요'
            : '화면을 불러오지 못했어요'}
      </p>
      <p className="text-body text-muted-foreground">
        {forbidden
          ? '이 작업에 필요한 권한을 관리자에게 확인해주세요'
          : '연결을 확인하고 다시 시도해주세요'}
      </p>
      {forbidden ? (
        <Link
          href={user ? homePathFor(user.role) : BACKOFFICE_LOGIN_PATH}
          className={buttonVariants({ variant: 'primary' })}
        >
          {user ? '첫 화면으로' : '로그인'}
        </Link>
      ) : (
        <Button variant="primary" onClick={reset}>
          다시 시도
        </Button>
      )}
    </div>
  );
}
