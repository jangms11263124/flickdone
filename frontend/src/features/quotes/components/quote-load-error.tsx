'use client';

import { useEffect, useState, useTransition, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  ArrowRight,
  CircleAlert,
  FileInput,
  RefreshCw,
  SearchX,
  type LucideIcon,
} from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  failedClaimQuoteNo,
  retryFailedClaim,
  useSessionStore,
} from '@/features/auth/stores/session-store';
import {
  loginHref,
  quoteNoFromNext,
} from '@/features/auth/utils/login-redirect';
import { cn } from '@/lib/utils';

/**
 * 견적을 불러오지 못함 (02 제작 조건 · 05 견적서 · 05-3 주문 확정). 본문 자리를 이 안내가 대신한다.
 * 모양은 가운데에 아이콘 · 무슨 일인지 · 할 일 버튼 하나 · 빠져나갈 글자 링크 하나(와이어프레임 14 C를 다듬음). 문구는 세 화면이 같다.
 * - 없는 견적: 회원이면 내 견적으로. 비회원이면 대부분 로그인해야 보이는 회원 견적(메일 링크 · 다른 기기)이라 로그인으로 바로 보낸다
 * - 로그인 직후 가져오기를 포기한 그 견적이면(session-store restoreSession) "찾을 수 없어요" 대신 다시 가져오기
 * - 그 밖(서버 · 연결 오류)은 다시 시도
 */
export function QuoteLoadError({
  notFound,
  onRetry,
}: {
  notFound: boolean;
  onRetry: () => void;
}) {
  const status = useSessionStore((state) => state.status);
  const pathname = usePathname();
  const router = useRouter();
  const toLogin = notFound && status === 'guest';
  const quoteNo = quoteNoFromNext(pathname);
  // 견적을 못 불러온 뒤에만 그려지므로(브라우저에서) 탭 저장소를 바로 읽는다
  const [failedClaim, setFailedClaim] = useState(failedClaimQuoteNo);
  const [claimFailed, setClaimFailed] = useState(false);
  const [claiming, startClaim] = useTransition();
  const canClaim =
    notFound &&
    status === 'authenticated' &&
    quoteNo !== null &&
    failedClaim === quoteNo;

  useEffect(() => {
    if (toLogin) router.replace(loginHref(pathname, 'view'));
  }, [toLogin, pathname, router]);

  const claimAgain = () =>
    startClaim(async () => {
      if (!quoteNo) return;
      setClaimFailed(false);
      try {
        const claimed = await retryFailedClaim(quoteNo);
        setFailedClaim(null);
        // 옮겼으면 다시 읽고, 가져올 것이 없으면(비회원 세션이 끝남) "찾을 수 없어요"로 바뀐다
        if (claimed) onRetry();
      } catch {
        setClaimFailed(true);
      }
    });

  // 로그인으로 옮겨 가는 동안 "찾을 수 없어요"가 잠깐 보이지 않게
  if (toLogin) return null;
  if (canClaim) {
    return (
      <LoadNotice
        tone="info"
        icon={FileInput}
        title="견적을 가져오지 못했어요"
        description={
          claimFailed
            ? '잠시 후 다시 가져와주세요'
            : '로그인 전에 만든 견적이에요'
        }
        action={
          <Button
            variant="primary"
            loading={claiming}
            loadingText="가져오는 중"
            onClick={claimAgain}
          >
            <RefreshCw aria-hidden="true" />
            다시 가져오기
          </Button>
        }
        secondary={<SecondaryLink href="/quotes">내 견적 보기</SecondaryLink>}
      />
    );
  }
  if (notFound) {
    return (
      <LoadNotice
        tone="neutral"
        icon={SearchX}
        title="견적을 찾을 수 없어요"
        description="주소를 확인해주세요"
        action={
          <Link
            href="/quotes"
            className={buttonVariants({ variant: 'primary' })}
          >
            내 견적 보기
            <ArrowRight aria-hidden="true" />
          </Link>
        }
        secondary={
          <SecondaryLink href="/quote/new">새 견적 받기</SecondaryLink>
        }
      />
    );
  }
  return (
    <LoadNotice
      tone="danger"
      icon={CircleAlert}
      title="견적을 불러오지 못했어요"
      description="잠시 후 다시 시도해주세요"
      action={
        <Button variant="primary" onClick={onRetry}>
          <RefreshCw aria-hidden="true" />
          다시 시도
        </Button>
      }
      secondary={<SecondaryLink href="/quotes">내 견적 보기</SecondaryLink>}
    />
  );
}

const TONE_CLASS = {
  info: 'bg-info-bg text-info',
  neutral: 'bg-secondary text-muted-foreground',
  danger: 'bg-danger-bg text-danger',
} as const;

/**
 * 본문 자리를 대신하는 안내: 상자 없이 여백만 두고 가운데에 색 원 아이콘 · 무슨 일인지(제목) · 한 줄 설명 ·
 * 할 일 버튼 하나와, 막다른 화면이 되지 않게 빠져나갈 글자 링크 하나. 버튼은 글자 폭에 맞춘다
 */
function LoadNotice({
  tone,
  icon: Icon,
  title,
  description,
  action,
  secondary,
}: {
  tone: keyof typeof TONE_CLASS;
  icon: LucideIcon;
  title: string;
  description: string;
  action: ReactNode;
  secondary: ReactNode;
}) {
  return (
    <section
      role="alert"
      className="mx-auto grid w-full max-w-sm justify-items-center py-16 text-center md:py-24"
    >
      <span
        className={cn(
          'grid size-12 place-items-center rounded-full',
          TONE_CLASS[tone],
        )}
      >
        <Icon className="size-6" aria-hidden="true" />
      </span>
      <h2 className="mt-5 text-title font-semibold text-balance break-keep">
        {title}
      </h2>
      <p className="mt-1.5 text-label text-balance break-keep text-muted-foreground">
        {description}
      </p>
      <div className="mt-6 grid justify-items-center gap-3">
        {action}
        {secondary}
      </div>
    </section>
  );
}

function SecondaryLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      className="text-label text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
    >
      {children}
    </Link>
  );
}
