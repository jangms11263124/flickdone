'use client';

import { PageError } from '@/components/layout/page-error';

/** 고객 화면(02 ~ 08) 오류 경계. 고객 헤더는 남기고 본문만 한국어 오류 화면으로 바꾼다 */
export default function CustomerError({
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  return <PageError retry={retry} />;
}
