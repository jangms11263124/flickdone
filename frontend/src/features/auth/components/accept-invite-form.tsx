'use client';

import { useRef, useState, useTransition, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { useRouter } from 'next/navigation';
import { CircleCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { acceptInvite } from '../api/auth-api';
import { useNewPasswordForm } from '../hooks/use-new-password-form';
import { useSessionStore } from '../stores/session-store';
import {
  INVITE_LINK_INVALID,
  acceptInviteFailure,
} from '../utils/auth-error-message';
import {
  homePathFor,
  loginAfterInviteAcceptHref,
} from '../utils/login-redirect';
import { AuthFrame, FormAlert } from './auth-card';
import { AuthNotice } from './auth-notice';
import { InviteLinkInvalid } from './invite-link-invalid';
import { NewPasswordFields } from './new-password-fields';

/**
 * 초대 메일 링크(`/accept-invite?token=…`)로 와서 비밀번호를 정하고 계정을 활성화한다 (docs/api.md 2장).
 * 활성화하면 로그인 화면으로 보내고 로그인 화면은 "계정을 활성화했어요"를 안내한다. 로그인은 따로 한다.
 * 링크를 쓸 수 없으면(400 TOKEN_INVALID) 폼 대신 안내를 보인다. 토큰이 맞는지 미리 묻는 API가 없어 제출한 뒤에 나온다.
 * 다른 계정으로 로그인한 채 수락했으면 로그인 화면이 그 사람을 바로 다른 화면으로 보내 안내를 못 보므로, 여기서 활성화했다고 알린다
 * (수락은 로그인 중인 계정의 토큰을 건드리지 않아 비밀번호 재설정과 달리 로그인 상태를 다시 확인하지 않는다)
 */
export function AcceptInviteForm({ token }: Readonly<{ token: string }>) {
  const router = useRouter();
  // 비밀번호 두 칸 · 칸 오류 · 폼 알림. 수락하면 로그인으로 옮기기 전에 두 칸을 비운다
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
  // 같은 틱에 두 번 제출돼도 요청은 하나만 (버튼이 잠기기 전). 수락한 뒤에는 로그인으로 옮겨 갈 때까지 잠가 둔다
  const submitting = useRef(false);
  const [linkInvalid, setLinkInvalid] = useState(false);
  const [accepted, setAccepted] = useState(false);
  // 다른 계정으로 로그인한 채 수락함. 그 사람의 기본 화면 주소를 두고 활성화했다는 안내를 보인다
  const [signedInHome, setSignedInHome] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current || !validate()) return;

    submitting.current = true;
    startTransition(async () => {
      try {
        await acceptInvite({ token, password: values.password });
      } catch (error) {
        const failure = acceptInviteFailure(error);
        if (failure === INVITE_LINK_INVALID) {
          flushSync(() => setLinkInvalid(true));
          // 폼이 사라지므로 안내 제목으로 포커스를 옮긴다
          noticeTitleRef.current?.focus();
        } else {
          showFailure(failure.field, failure.message);
        }
        submitting.current = false;
        return;
      }
      // 수락했으면 입력한 비밀번호는 더 쓰지 않는다. 실패해 이 화면에 머물면 위에서 그대로 둔다
      setAccepted(true);
      clearPasswords();
      const { status, user } = useSessionStore.getState();
      if (status === 'authenticated' && user) {
        flushSync(() => setSignedInHome(homePathFor(user.role)));
        noticeTitleRef.current?.focus();
        return;
      }
      router.replace(loginAfterInviteAcceptHref());
    });
  };

  if (linkInvalid) return <InviteLinkInvalid titleRef={noticeTitleRef} />;
  if (signedInHome) {
    return (
      <AuthNotice
        titleRef={noticeTitleRef}
        icon={CircleCheck}
        title="계정을 활성화했어요"
        description="초대받은 계정으로 쓰려면 로그아웃하고 다시 로그인해주세요"
        action={{ href: signedInHome, label: '계속하기' }}
        // 로그인한 사람은 로그인 화면이 바로 다른 화면으로 보내므로 두지 않는다
        backToLogin={false}
      />
    );
  }

  return (
    <AuthFrame>
      <h1 id="auth-title" className="text-section">
        비밀번호 설정
      </h1>
      <p className="-mt-2 text-label text-muted-foreground">
        초대받은 계정에서 쓸 비밀번호를 정해주세요
      </p>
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
          label="비밀번호"
        />
        {formError && <FormAlert>{formError}</FormAlert>}
        <Button
          type="submit"
          variant="primary"
          loading={pending || accepted}
          loadingText="활성화하는 중"
          // 소셜 버튼이 없어 알약형 그대로 둔다(모서리 12px는 01 · 01-2 제출 버튼만, docs/ui-rules.md 2.4)
          className="w-full"
        >
          계정 활성화
        </Button>
      </form>
    </AuthFrame>
  );
}
