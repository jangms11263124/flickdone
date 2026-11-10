'use client';

import { useId } from 'react';
import { CircleCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FormAlert } from '@/features/auth/components/auth-card';
import { useResetMail } from '../hooks/use-reset-mail';

/**
 * 비밀번호 카드: 로그인한 채 바로 바꾸는 API가 없어 지금 이메일로 재설정 메일을 보낸다(POST /auth/password-reset).
 * 기본 정보의 '고치기'와 바꾸는 방법이 달라 카드를 나눈다. 보낸 뒤에는 설명 자리에 보냈다는 안내를 두고 '다시 받기'로 바꾼다
 */
export function PasswordCard({ email }: Readonly<{ email: string }>) {
  const titleId = useId();
  const { send, pending, sent, error } = useResetMail(email);
  const label = sent > 0 ? '다시 받기' : '메일 받기';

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
          onClick={send}
          // 버튼만 훑어도 무엇의 메일인지 들리게 한다(보이는 글을 이름 안에 둔다). 보내는 중에는 '보내는 중'을 읽는다
          aria-label={pending ? undefined : `비밀번호 변경 ${label}`}
        >
          {label}
        </Button>
      </div>
      {/* 처음부터 있는 알림 영역. 다시 받기를 눌러도 같은 문구라 횟수를 key로 새로 그려 다시 읽게 한다 */}
      <p role="status" className="text-label text-muted-foreground">
        {sent > 0 ? (
          <span key={sent} className="inline-flex items-start gap-1.5">
            <CircleCheck
              className="mt-0.5 size-4 shrink-0 text-success"
              aria-hidden="true"
            />
            메일을 보냈어요. 1시간 안에 링크에서 바꿔주세요.
          </span>
        ) : (
          '메일로 받은 링크에서 바꿀 수 있어요.'
        )}
      </p>
      {error && (
        <div className="mt-1.5">
          <FormAlert>{error}</FormAlert>
        </div>
      )}
    </section>
  );
}
