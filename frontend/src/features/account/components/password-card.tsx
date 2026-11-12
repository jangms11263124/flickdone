'use client';

import { useId } from 'react';
import { CircleCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FormAlert } from '@/features/auth/components/auth-card';
import { RESET_MAIL_HOURLY_LIMIT, useResetMail } from '../hooks/use-reset-mail';

/**
 * 비밀번호 카드: 로그인한 채 바로 바꾸는 API가 없어 지금 이메일로 재설정 메일을 보낸다(POST /auth/password-reset).
 * 기본 정보의 '고치기'와 바꾸는 방법이 달라 카드를 나눈다. 어느 주소로 가는지 보이고,
 * 보낸 뒤에는 그 자리에 보냈다는 안내와 바꾸면 생기는 일(모든 기기 로그아웃)을 두고 '다시 받기'로 바꾼다.
 * 서버는 같은 이메일로 1시간에 3번까지만 실제로 보내므로(늘 같은 202), 이 화면에서 3번 보냈으면 버튼을 잠근다
 */
export function PasswordCard({ email }: Readonly<{ email: string }>) {
  const titleId = useId();
  const { send, pending, sent, error } = useResetMail(email);
  const label = sent > 0 ? '다시 받기' : '메일 받기';
  const limited = sent >= RESET_MAIL_HOURLY_LIMIT;

  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-1.5 rounded-card border border-border bg-card p-4 md:px-6 md:py-5"
    >
      <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-2">
        <h2 id={titleId} className="mr-auto text-title font-semibold">
          비밀번호
        </h2>
        <Button
          variant="secondary"
          size="sm"
          loading={pending}
          loadingText="보내는 중"
          disabled={limited}
          onClick={send}
          // 버튼만 훑어도 무엇의 메일인지 들리게 한다(보이는 글을 이름 안에 둔다). 보내는 중에는 '보내는 중'을 읽는다
          aria-label={pending ? undefined : `비밀번호 변경 ${label}`}
        >
          {label}
        </Button>
      </div>
      {/* 처음부터 있는 알림 영역. 다시 받기를 눌러도 같은 문구라 횟수를 key로 새로 그려 다시 읽게 한다 */}
      <div
        role="status"
        className="grid gap-1 text-label text-muted-foreground"
      >
        {sent > 0 ? (
          <div key={sent} className="grid gap-1">
            <p className="inline-flex items-start gap-1.5 text-foreground">
              <CircleCheck
                className="mt-0.5 size-4 shrink-0 text-success"
                aria-hidden="true"
              />
              메일을 보냈어요. 1시간 안에 링크에서 바꿔주세요.
            </p>
            <p>바꾸면 모든 기기에서 로그아웃돼요.</p>
            {sent > 1 && (
              <p>
                {limited
                  ? `메일은 1시간에 ${RESET_MAIL_HOURLY_LIMIT}번까지 보낼 수 있어요. 받은 메일함과 스팸함을 확인해주세요.`
                  : '메일이 오지 않으면 스팸함을 확인해주세요.'}
              </p>
            )}
          </div>
        ) : (
          // 긴 이메일도 카드 안에서 줄을 바꾸고, 마지막 줄에 낱말 하나만 남지 않게 고르게 나눈다
          <p className="wrap-anywhere text-pretty">
            <span className="text-foreground">{email}</span>로 바꾸는 링크를
            보내요.
          </p>
        )}
      </div>
      {error && (
        <div className="mt-1.5">
          <FormAlert>{error}</FormAlert>
        </div>
      )}
    </section>
  );
}
