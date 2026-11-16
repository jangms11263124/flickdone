'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Button, buttonVariants } from '@/components/ui/button';
import { useSessionStore } from '@/features/auth/stores/session-store';
import { loginHref } from '@/features/auth/utils/login-redirect';
import { quoteEditPath } from '@/features/quotes/utils/quote-route';
import { isApiError } from '@/lib/api';
import { createExhibitQuote } from '../api/exhibits-api';

function failureMessage(error: unknown) {
  if (isApiError(error)) {
    if (error.status === 409 || error.status === 404)
      return '지금은 이 작품의 견적을 받을 수 없어요. 작품을 다시 조회해주세요.';
    if (error.status === 429)
      return '견적 요청 한도에 도달했어요. 잠시 후 다시 시도해주세요.';
    if (error.code === 'MATERIAL_FINISH_INCOMPATIBLE')
      return '작품의 제작 조건을 확인 중이에요. 나중에 다시 시도해주세요.';
  }
  return '견적을 만들지 못했어요. 다시 시도해주세요.';
}

export function ExhibitQuoteButton({ number }: { number: number }) {
  const router = useRouter();
  const { status, user } = useSessionStore();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const signIn = loginHref(`/tactilemuseum/${number}`);
  useEffect(() => () => request.current?.abort(), []);

  async function create() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError(null);
    try {
      const { quoteNo } = await createExhibitQuote(number, controller.signal);
      if (!controller.signal.aborted) router.push(quoteEditPath(quoteNo));
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (isApiError(failure) && failure.status === 401) {
        router.push(signIn);
        return;
      }
      setError(failureMessage(failure));
      request.current = null;
      setPending(false);
    }
  }

  if (status === 'loading')
    return <p role="status">로그인 상태를 확인하고 있어요.</p>;
  if (!user)
    return (
      <Link href={signIn} className={buttonVariants({ variant: 'primary' })}>
        로그인하고 견적 받기
      </Link>
    );
  if (user.role !== 'CUSTOMER')
    return (
      <p className="text-label text-muted-foreground">
        견적은 고객 계정에서 받을 수 있어요.
      </p>
    );
  return (
    <div className="grid gap-3">
      <p className="text-label text-muted-foreground">
        작품 1개의 기본 제작 조건으로 시작해요. 다음 화면에서 조건과 금액을
        확인할 수 있어요.
      </p>
      {error && (
        <p role="alert" className="text-label text-danger">
          {error}
        </p>
      )}
      <div>
        <Button
          variant="primary"
          loading={pending}
          loadingText="견적 만드는 중"
          onClick={() => void create()}
        >
          이 작품 견적 받기
        </Button>
      </div>
    </div>
  );
}
