'use client';

import {
  useRef,
  useState,
  useTransition,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { flushSync } from 'react-dom';
import Link from 'next/link';
import { MailCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Sentences } from '@/components/ui/sentences';
import { requestPasswordResetMail } from '../api/auth-api';
import { resetMailFailure } from '../utils/auth-error-message';
import { validateResetEmail } from '../utils/auth-validation';
import { focusField } from '../utils/focus-field';
import { LOGIN_PATH } from '../utils/login-redirect';
import { AuthFrame, FormAlert } from './auth-card';

/** 계정이 있는지 알려 주지 않도록 이메일이 있든 없든 같은 안내를 보인다 (서버도 같은 202, docs/api.md 2장) */
export const RESET_MAIL_SENT_MESSAGE =
  '가입한 이메일이면 비밀번호를 바꿀 수 있는 링크를 보내드렸어요. 링크는 1시간 동안 쓸 수 있어요.';

/**
 * 비밀번호 재설정 메일 요청 (`/password-reset`, 01 "비밀번호 찾기"에서 옴). 이메일을 넣으면 재설정 메일을 요청하고,
 * 폼 카드 대신 상자 없이 가운데에 "메일함을 확인해주세요" 안내를 보인다. 안내에서 같은 주소로 다시 받거나 주소를 고칠 수 있다.
 * 같은 이메일로 1시간에 3번까지만 보내지만 그 뒤에도 서버는 같은 응답이라 화면은 알 수 없다
 */
export function PasswordResetRequest() {
  const formRef = useRef<HTMLFormElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  // 같은 틱에 두 번 눌러도 요청은 하나만 (버튼이 잠기기 전)
  const submitting = useRef(false);
  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState<string>();
  const [formError, setFormError] = useState<string | null>(null);
  // 메일을 요청한 주소. 있으면 폼 대신 메일함 안내를 보인다
  const [sentTo, setSentTo] = useState<string | null>(null);
  // 안내의 '다시 받기'만 도는 표시를 보인다. 첫 요청이 끝나 안내를 그리는 순간에는 transition이 아직 끝나지 않아
  // pending을 같이 쓰면 막 나타난 '다시 받기'가 잠깐 보내는 중으로 보인다
  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState(false);
  const [pending, startTransition] = useTransition();

  const change = (event: ChangeEvent<HTMLInputElement>) => {
    setEmail(event.target.value);
    setEmailError(undefined);
    // 고친 입력에는 지난 제출의 실패 알림이 맞지 않는다
    setFormError(null);
  };

  /** 메일을 요청하고, 성공하면 sent를 그린 뒤 부른다. 실패는 이메일 칸 오류나 알림으로 보인다 */
  const request = (address: string, sent: () => void) => {
    submitting.current = true;
    startTransition(async () => {
      try {
        await requestPasswordResetMail(address);
        sent();
      } catch (error) {
        const failure = resetMailFailure(error);
        // 이메일 칸 오류는 폼에서 보이므로 안내 화면이었으면 폼으로 돌아간다
        flushSync(() => {
          if (failure.field) {
            setSentTo(null);
            setEmailError(failure.message);
          } else {
            setFormError(failure.message);
          }
        });
        if (failure.field) focusField(formRef.current, failure.field);
      }
      setResending(false);
      submitting.current = false;
    });
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current) return;
    const found = validateResetEmail(email);
    // 포커스를 옮기기 전에 입력에 aria-invalid · 오류 연결이 붙어 있어야 화면 읽기 프로그램이 오류까지 읽는다
    flushSync(() => {
      setEmailError(found.email);
      setFormError(null);
    });
    if (found.email) {
      focusField(formRef.current, 'email');
      return;
    }
    const address = email.trim();
    request(address, () => {
      flushSync(() => {
        setSentTo(address);
        setResent(false);
      });
      // 폼이 사라지므로 바뀐 제목으로 포커스를 옮겨 안내부터 읽게 한다
      titleRef.current?.focus();
    });
  };

  const resend = () => {
    if (submitting.current || !sentTo) return;
    setFormError(null);
    setResent(false);
    setResending(true);
    request(sentTo, () => setResent(true));
  };

  const edit = () => {
    flushSync(() => {
      setSentTo(null);
      setFormError(null);
      setResent(false);
    });
    focusField(formRef.current, 'email');
  };

  const backToLogin = (
    <Link
      href={LOGIN_PATH}
      className="inline-flex min-h-11 items-center text-label text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
    >
      로그인으로 돌아가기
    </Link>
  );

  // 요청 뒤 안내는 폼 자리를 대신하는 안내라 상자 없이 가운데에 둔다. 배치는 링크 오류 안내 · 05 불러오기 실패와 같다 (docs/ui-rules.md 3.4)
  if (sentTo) {
    return (
      <section
        aria-labelledby="auth-title"
        className="mx-auto grid w-full max-w-110 justify-items-center text-center"
      >
        <span className="grid size-12 place-items-center rounded-full bg-info-bg text-info">
          <MailCheck className="size-6" aria-hidden="true" />
        </span>
        <h1
          ref={titleRef}
          id="auth-title"
          tabIndex={-1}
          className="mt-5 text-title font-semibold text-balance outline-none"
        >
          메일함을 확인해주세요
        </h1>
        <p className="mt-1.5 text-label text-balance text-muted-foreground">
          <Sentences text={RESET_MAIL_SENT_MESSAGE} />
        </p>
        <div className="mt-6 flex w-full items-center gap-3 rounded-card bg-secondary px-3 py-2.5 text-left">
          <span className="min-w-0 flex-1 text-label break-all">{sentTo}</span>
          <Button
            variant="quiet"
            size="sm"
            onClick={edit}
            disabled={resending}
            aria-label="이메일 고치기"
          >
            고치기
          </Button>
        </div>
        {formError && (
          <div className="mt-3 w-full text-left">
            <FormAlert>{formError}</FormAlert>
          </div>
        )}
        <Button
          variant="secondary"
          loading={resending}
          loadingText="보내는 중"
          onClick={resend}
          className="mt-3 w-full"
        >
          다시 받기
        </Button>
        {/* 다시 보낸 것을 화면 읽기 프로그램에도 알린다. 알림 영역은 늘 두고(숨겼다 보이면 읽지 않는 프로그램이 있다), 비었으면 높이 · 여백이 없다 */}
        <p
          role="status"
          className="mt-2 text-label text-muted-foreground empty:mt-0"
        >
          {resent ? '메일을 다시 보냈어요.' : ''}
        </p>
        <div className="mt-3">{backToLogin}</div>
      </section>
    );
  }

  return (
    <AuthFrame>
      <h1
        ref={titleRef}
        id="auth-title"
        tabIndex={-1}
        className="text-section outline-none"
      >
        비밀번호 찾기
      </h1>
      <p className="text-label text-pretty text-muted-foreground">
        가입한 이메일로 비밀번호를 바꿀 수 있는 링크를 보내드려요.
      </p>
      {/* 화면이 준비되기 전에 제출돼도 이메일이 주소(GET)에 붙지 않게 POST로 둔다 */}
      <form
        ref={formRef}
        method="post"
        noValidate
        onSubmit={submit}
        className="grid gap-5"
      >
        <Field label="이메일" error={emailError}>
          <Input
            name="email"
            type="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="name@company.com"
            value={email}
            onChange={change}
          />
        </Field>
        {formError && <FormAlert>{formError}</FormAlert>}
        <Button
          type="submit"
          variant="primary"
          loading={pending}
          loadingText="보내는 중"
          // 소셜 버튼이 없어 알약형 그대로 둔다(모서리 12px는 01 · 01-2 제출 버튼만, docs/ui-rules.md 2.4)
          className="w-full"
        >
          재설정 링크 받기
        </Button>
      </form>
      <p className="text-center">{backToLogin}</p>
    </AuthFrame>
  );
}
