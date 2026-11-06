'use client';

import { useSearchParams } from 'next/navigation';
import { PasswordResetChange } from './password-reset-change';
import { PasswordResetRequest } from './password-reset-request';

/**
 * 비밀번호 재설정 (`/password-reset`, P1). 메일 링크의 token이 있으면 새 비밀번호를 정하고, 없으면 재설정 메일을 요청한다.
 * 링크마다 처음 상태로 그리도록 token을 key로 둔다
 */
export function PasswordReset() {
  const token = useSearchParams().get('token');
  return token ? (
    <PasswordResetChange key={token} token={token} />
  ) : (
    <PasswordResetRequest />
  );
}
