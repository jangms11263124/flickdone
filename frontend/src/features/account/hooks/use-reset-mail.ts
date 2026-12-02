'use client';

import { useRef, useState, useTransition } from 'react';
import { requestPasswordResetMail } from '@/features/auth/api/auth-api';
import { resetMailFailure } from '@/features/auth/utils/auth-error-message';

/** 같은 이메일로 1시간에 실제로 보내는 횟수 (docs/api.md 2장 POST /auth/password-reset) */
export const RESET_MAIL_HOURLY_LIMIT = 3;

/**
 * 로그인한 고객의 이메일로 비밀번호 재설정 메일을 보낸다 (POST /auth/password-reset `{ email }`, 202).
 * 로그인한 채 비밀번호를 바로 바꾸는 API가 없어 메일 링크(`/password-reset?token=…`)로 바꾼다.
 * 같은 이메일로 1시간에 3번까지만 실제로 보내지만 서버는 늘 같은 202라 화면은 알 수 없다
 */
export function useResetMail(email: string) {
  // 같은 틱에 두 번 눌러도 요청은 하나만 (버튼이 잠기기 전)
  const sending = useRef(false);
  const [pending, startTransition] = useTransition();
  /** 이번에 보낸 횟수. 0이면 아직 보내지 않았다 */
  const [sent, setSent] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const send = () => {
    if (sending.current) return;
    sending.current = true;
    setError(null);
    startTransition(async () => {
      try {
        await requestPasswordResetMail(email);
        setSent((count) => count + 1);
      } catch (error_) {
        setError(resetMailFailure(error_).message);
      }
      sending.current = false;
    });
  };

  return { send, pending, sent, error };
}
