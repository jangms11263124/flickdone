'use client';

import { useRef, useState, useTransition, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CircleCheck, MailX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { resetPassword } from '../api/auth-api';
import { useNewPasswordForm } from '../hooks/use-new-password-form';
import { recheckSession, useSessionStore } from '../stores/session-store';
import {
  RESET_LINK_INVALID,
  resetPasswordFailure,
} from '../utils/auth-error-message';
import {
  homePathFor,
  loginAfterPasswordChangeHref,
  loginPathFor,
  passwordResetPathFor,
  type LoginAudience,
} from '../utils/login-redirect';
import { AuthFrame, FormAlert } from './auth-card';
import { AuthNotice } from './auth-notice';
import { NewPasswordFields } from './new-password-fields';

/**
 * 재설정 메일 링크(`/password-reset?token=…`)로 와서 새 비밀번호를 정한다. 바꾸면 로그인 화면으로 보내고
 * 로그인 화면은 "비밀번호를 바꿨어요"를 안내한다. 링크는 1시간 동안 한 번만 쓸 수 있다 (docs/api.md 2장).
 * 링크를 쓸 수 없으면(400 TOKEN_INVALID) 폼 대신 메일을 다시 받으라는 안내를 보인다.
 * 다른 계정으로 로그인한 채 바꿨으면 로그인 화면이 그 사람을 바로 다른 화면으로 보내 안내를 못 보므로, 여기서 바꿨다고 알린다(docs/screens.md 5장 66번).
 * 토큰이 맞는지 미리 묻는 API가 없어서 이 안내는 제출한 뒤에 나온다.
 * audience가 backoffice면(운영자 · 관리자 메일 링크 `/backoffice/password-reset?token=…`) 바꾼 뒤 관리자 로그인으로 보낸다.
 * onRequestAgain은 쓸 수 없는 링크에서 '메일 다시 받기'를 누를 때 부른다. token을 주소에서 이미 뺐으면 같은 주소로 가는 링크라
 * 화면이 저절로 바뀌지 않으므로, 부르는 쪽이 이 token을 잊어 메일 요청 폼으로 바꾼다
 */
export function PasswordResetChange({
  token,
  audience = 'customer',
  onRequestAgain,
}: Readonly<{
  token: string;
  audience?: LoginAudience;
  onRequestAgain?: () => void;
}>) {
  const router = useRouter();
  // 새 비밀번호 두 칸 · 칸 오류 · 폼 알림. 바꾸면 로그인으로 옮기기 전에 두 칸을 비운다
  const {
    formRef,
    values,
    errors,
    formError,
    change,
    validate,
    showFailure,
    clearPasswords,
  } = useNewPasswordForm();
  const noticeTitleRef = useRef<HTMLHeadingElement>(null);
  // 같은 틱에 두 번 제출돼도 요청은 하나만 (버튼이 잠기기 전). 바꾼 뒤에는 로그인으로 옮겨 갈 때까지 잠가 둔다
  const submitting = useRef(false);
  const [linkInvalid, setLinkInvalid] = useState(false);
  const [changed, setChanged] = useState(false);
  // 다른 계정으로 로그인한 채 바꿈. 그 사람의 기본 화면 주소를 두고 바꿨다는 안내를 보인다
  const [signedInHome, setSignedInHome] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current || !validate()) return;

    submitting.current = true;
    startTransition(async () => {
      try {
        await resetPassword({ token, password: values.password });
      } catch (error) {
        const failure = resetPasswordFailure(error);
        if (failure === RESET_LINK_INVALID) {
          flushSync(() => setLinkInvalid(true));
          // 폼이 사라지므로 안내 제목으로 포커스를 옮긴다
          noticeTitleRef.current?.focus();
        } else {
          showFailure(failure.field, failure.message);
        }
        submitting.current = false;
        return;
      }
      // 바꿨으면 입력한 새 비밀번호는 더 쓰지 않는다. 실패해 이 화면에 머물면 위에서 그대로 둔다
      setChanged(true);
      clearPasswords();
      // 로그인한 채 그 계정을 바꿨으면 서버가 로그인을 폐기했다. 로그인 화면이 옛 상태로 다른 화면에 보내지 않게 먼저 확인한다
      await recheckSession();
      const { status, user } = useSessionStore.getState();
      if (status === 'authenticated' && user) {
        flushSync(() => setSignedInHome(homePathFor(user.role)));
        noticeTitleRef.current?.focus();
        return;
      }
      router.replace(loginAfterPasswordChangeHref(audience));
    });
  };

  if (linkInvalid) {
    return (
      <AuthNotice
        titleRef={noticeTitleRef}
        icon={MailX}
        title="링크를 쓸 수 없어요"
        description="재설정 메일을 다시 받아주세요"
        action={{
          href: passwordResetPathFor(audience),
          label: '메일 다시 받기',
          onClick: onRequestAgain,
        }}
        loginPath={loginPathFor(audience)}
      />
    );
  }
  if (signedInHome) {
    return (
      <AuthNotice
        titleRef={noticeTitleRef}
        icon={CircleCheck}
        title="비밀번호를 바꿨어요"
        description="바꾼 계정으로 쓰려면 로그아웃하고 다시 로그인해주세요"
        action={{ href: signedInHome, label: '계속하기' }}
        // 로그인한 사람은 로그인 화면이 바로 다른 화면으로 보내므로 두지 않는다
        backToLogin={false}
      />
    );
  }

  return (
    <AuthFrame>
      <h1 id="auth-title" className="text-section">
        새 비밀번호를 정해주세요
      </h1>
      {/* 화면이 준비되기 전에 제출돼도 비밀번호가 주소(GET)에 붙지 않게 POST로 둔다 */}
      <form
        ref={formRef}
        method="post"
        noValidate
        onSubmit={submit}
        className="grid gap-5"
      >
        <NewPasswordFields
          values={values}
          errors={errors}
          onChange={change}
          label="새 비밀번호"
        />
        {formError && <FormAlert>{formError}</FormAlert>}
        <Button
          type="submit"
          variant="primary"
          loading={pending || changed}
          loadingText="바꾸는 중"
          className="w-full"
        >
          비밀번호 바꾸기
        </Button>
      </form>
      {/* 메일 링크로 바로 온 화면이라 바꾸지 않고 나갈 길을 둔다 (재설정 요청 화면과 같음) */}
      <p className="text-center">
        <Link
          href={loginPathFor(audience)}
          className="inline-flex min-h-11 items-center text-label text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        >
          로그인으로 돌아가기
        </Link>
      </p>
    </AuthFrame>
  );
}
