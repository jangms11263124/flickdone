'use client';

import { useSearchParams } from 'next/navigation';
import type { LoginAudience } from '../utils/login-redirect';
import { AuthColumns, RESET_INTRO } from './auth-card';
import { PasswordResetChange } from './password-reset-change';
import { PasswordResetRequest } from './password-reset-request';

/**
 * 비밀번호 재설정 (`/password-reset`, P1). 메일 링크의 token이 있으면 새 비밀번호를 정하고, 없으면 재설정 메일을 요청한다.
 * 링크마다 처음 상태로 그리도록 token을 key로 둔다.
 * 큰 화면은 로그인 · 가입과 같은 2단에 왼쪽은 바꾸는 순서를 두어, 로그인에서 오가도 카드가 같은 자리에 있다 (docs/ui-rules.md 3.16).
 * audience가 backoffice면 관리자 쪽 재설정(`/backoffice/password-reset`)이다. 관리자 로그인처럼 소개 없이 카드 하나만 두고,
 * 로그인으로 돌아가는 길과 바꾼 뒤 가는 곳이 모두 관리자 로그인이다
 */
export function PasswordReset({
  audience = 'customer',
}: Readonly<{ audience?: LoginAudience }>) {
  const token = useSearchParams().get('token');
  const content = token ? (
    <PasswordResetChange key={token} token={token} audience={audience} />
  ) : (
    <PasswordResetRequest audience={audience} />
  );
  if (audience === 'backoffice') return content;
  return <AuthColumns intro={RESET_INTRO}>{content}</AuthColumns>;
}
