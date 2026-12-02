'use client';

import type { ReactNode } from 'react';
import { useLinkToken } from '../hooks/use-link-token';
import type { LoginAudience } from '../utils/login-redirect';
import { AuthColumns, RESET_INTRO } from './auth-card';
import { PasswordResetChange } from './password-reset-change';
import { PasswordResetRequest } from './password-reset-request';

/**
 * 비밀번호 재설정 (`/password-reset`, P1). 메일 링크의 token이 있으면 새 비밀번호를 정하고, 없으면 재설정 메일을 요청한다.
 * token은 주소창 · 방문 기록에 남지 않게 처음 읽을 때 주소에서 빼고 이 탭에 둔다(useLinkToken). 새로고침해도 같은 화면이다.
 * 링크마다 처음 상태로 그리도록 token을 key로 둔다.
 * 큰 화면은 로그인 · 가입과 같은 2단에 왼쪽은 바꾸는 순서를 두어, 로그인에서 오가도 카드가 같은 자리에 있다 (docs/ui-rules.md 3.16).
 * audience가 backoffice면 관리자 쪽 재설정(`/backoffice/password-reset`)이다. 관리자 로그인처럼 소개 없이 카드 하나만 두고,
 * 로그인으로 돌아가는 길과 바꾼 뒤 가는 곳이 모두 관리자 로그인이다
 */
export function PasswordReset({
  audience = 'customer',
}: Readonly<{ audience?: LoginAudience }>) {
  const { token, forget } = useLinkToken(
    audience === 'backoffice' ? 'backoffice-password-reset' : 'password-reset',
  );
  // 이 탭에 둔 token을 읽기 전(서버 · 첫 그리기)에는 비워 둔다. 새로고침한 새 비밀번호 화면이 메일 요청 폼으로 잠깐 보이지 않게
  let content: ReactNode = null;
  if (token) {
    content = (
      <PasswordResetChange
        key={token}
        token={token}
        audience={audience}
        onRequestAgain={forget}
      />
    );
  } else if (token === null) {
    content = <PasswordResetRequest audience={audience} />;
  }
  if (audience === 'backoffice') return content;
  return <AuthColumns intro={RESET_INTRO}>{content}</AuthColumns>;
}
