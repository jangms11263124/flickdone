'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Button, buttonVariants } from '@/components/ui/button';
import { useSessionStore } from '@/features/auth/stores/session-store';
import { loginHref } from '@/features/auth/utils/login-redirect';

/**
 * 견적을 불러오지 못함 (02 제작 조건 · 05 견적서 · 05-3 주문 확정). 없는 견적이면 내 견적으로, 그 밖은 다시 시도.
 * 비회원에게 없는 견적은 대부분 로그인해야 보이는 회원 견적(메일 링크 · 다른 기기)이라 로그인으로 바로 보낸다.
 * 로그인하면 같은 주소로 돌아온다 (비회원 견적이 없기 전에는 화면이 로그인으로 보내던 것과 같다)
 */
export function QuoteLoadError({
  message,
  notFound,
  onRetry,
}: {
  message: string;
  notFound: boolean;
  onRetry: () => void;
}) {
  const guest = useSessionStore((state) => state.status === 'guest');
  const pathname = usePathname();
  const router = useRouter();
  const toLogin = notFound && guest;

  useEffect(() => {
    if (toLogin) router.replace(loginHref(pathname, 'view'));
  }, [toLogin, pathname, router]);

  // 로그인으로 옮겨 가는 동안 "찾을 수 없어요"가 잠깐 보이지 않게
  if (toLogin) return null;
  return (
    <div role="alert" className="grid justify-items-start gap-3 py-12">
      <p className="text-body">{message}</p>
      {notFound ? (
        <Link href="/quotes" className={buttonVariants()}>
          내 견적 보기
        </Link>
      ) : (
        <Button onClick={onRetry}>다시 시도</Button>
      )}
    </div>
  );
}
