'use client';

import Link from 'next/link';
import { Button, buttonVariants } from '@/components/ui/button';

/**
 * 고객 · 인증 화면을 그리다 오류가 났을 때 보이는 화면 (app/(customer)/error.tsx · app/(auth)/error.tsx, S15P31D110-310).
 * Next 기본 영어 화면 대신 한국어로 할 일을 알린다. 헤더는 레이아웃에 남고, 내부 오류 내용은 보이지 않는다.
 * '다시 시도'는 retry로 화면 데이터를 다시 받아 그린다
 */
export function PageError({ retry }: Readonly<{ retry: () => void }>) {
  return (
    <div
      role="alert"
      className="grid justify-items-center gap-4 py-20 text-center md:py-28"
    >
      <div className="grid gap-1">
        <h1 className="text-page">화면을 불러오지 못했어요</h1>
        <p className="text-body text-muted-foreground">
          잠시 뒤 다시 시도해주세요
        </p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <Link href="/" className={buttonVariants()}>
          홈으로
        </Link>
        <Button variant="primary" onClick={retry}>
          다시 시도
        </Button>
      </div>
    </div>
  );
}
