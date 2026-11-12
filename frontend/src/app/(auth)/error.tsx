'use client';

import { PageError } from '@/components/layout/page-error';

/** 로그인 · 가입 · 비밀번호 재설정 화면 오류 경계. 고객 화면과 같은 한국어 오류 화면을 쓴다 */
export default function AuthError({
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  return <PageError retry={retry} />;
}
