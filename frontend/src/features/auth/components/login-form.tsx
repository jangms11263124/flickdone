'use client';

import {
  useLayoutEffect,
  useRef,
  useState,
  useTransition,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { flushSync } from 'react-dom';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Info } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { Sentences } from '@/components/ui/sentences';
import { requestLogin } from '../api/auth-api';
import { useHandedOverEmail } from '../hooks/use-handed-over-email';
import { useSignedInRedirect } from '../hooks/use-signed-in-redirect';
import { startSession, useSessionStore } from '../stores/session-store';
import {
  LOGIN_FAILED_MESSAGE,
  loginFailure,
} from '../utils/auth-error-message';
import {
  LOGIN_FIELDS,
  firstErrorField,
  validateLogin,
  type FieldErrors,
  type LoginField,
  type LoginValues,
} from '../utils/auth-validation';
import { focusField } from '../utils/focus-field';
import { loginNotice } from '../utils/login-notice';
import {
  PASSWORD_RESET_PATH,
  quoteNoFromNext,
  signupHref,
} from '../utils/login-redirect';
import { AUTH_BUTTON_SHAPE, AuthCard, FormAlert } from './auth-card';
import { SocialSignIn } from './social-sign-in';

/** 비밀번호만 비운다(이메일은 남긴다). 이미 비었으면 그대로 */
const withoutPassword = (current: LoginValues): LoginValues =>
  current.password ? { ...current, password: '' } : current;

/**
 * 01 로그인 (F3-01, F4-04). 이메일 · 비밀번호로 로그인하고 돌아갈 주소(next)나 역할별 기본 화면으로 보낸다.
 * 비밀번호 찾기는 재설정 화면(/password-reset)으로 간다. 로그인 유지를 체크하면 14일 동안 로그인이 유지되고,
 * 체크하지 않으면 브라우저를 닫을 때 로그아웃된다(늦어도 하루 뒤, docs/api.md 2장 POST /auth/login).
 * 소셜 로그인(기업이 나중에 연결)은 "준비 중"으로 보이되 누를 수 없다 (docs/screens.md 4장 · 5장 15 · 90번)
 */
export function LoginForm() {
  const searchParams = useSearchParams();
  const next = searchParams.get('next');
  const signedIn = useSignedInRedirect(next);
  const notice = loginNotice(next, searchParams.get('reason'));
  const formRef = useRef<HTMLFormElement>(null);
  // 같은 틱에 두 번 제출돼도 요청은 하나만 (버튼이 잠기기 전)
  const submitting = useRef(false);
  const [values, setValues] = useState<LoginValues>({
    email: '',
    password: '',
  });
  // 공용 PC에서 로그인이 남지 않게 꺼 둔 채로 시작한다 (docs/ui-rules.md 2.15)
  const [rememberMe, setRememberMe] = useState(false);
  const [errors, setErrors] = useState<FieldErrors<LoginField>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  // cacheComponents라 다른 화면으로 옮겨도 이 화면은 숨은 채 DOM에 남는다(Activity, display: none).
  // 비밀번호가 다른 화면에서 읽히지 않게 로그인에 성공하면 옮기기 전에(submit), 링크 · 뒤로 가기로 떠나면 숨을 때 비운다.
  // useLayoutEffect의 정리 함수는 화면이 숨을 때 돈다 (Next 문서 "Preserving UI state")
  // 로그인 유지도 함께 끈다. 숨은 화면이 다시 보일 때(로그아웃 뒤 다른 사람이 여는 등) 지난 체크가 남지 않게
  useLayoutEffect(
    () => () => {
      setValues(withoutPassword);
      setRememberMe(false);
    },
    [],
  );

  // 가입 화면의 "이미 가입한 이메일 · 로그인하기"로 왔으면 그 이메일을 한 번만 채운다(이미 입력했으면 두지 않는다).
  // 렌더 중에 앞 값과 비교해 맞춘다
  const handedEmail = useHandedOverEmail();
  const [filledEmail, setFilledEmail] = useState('');
  if (handedEmail && filledEmail !== handedEmail) {
    setFilledEmail(handedEmail);
    setValues((current) =>
      current.email ? current : { ...current, email: handedEmail },
    );
  }

  const change =
    (field: LoginField) => (event: ChangeEvent<HTMLInputElement>) => {
      const { value } = event.target;
      setValues((current) => ({ ...current, [field]: value }));
      setErrors((current) => ({ ...current, [field]: undefined }));
      // 고친 입력에는 지난 제출의 실패 알림이 맞지 않는다
      setFormError(null);
    };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current || signedIn) return;
    const found = validateLogin(values);
    // 포커스를 옮기기 전에 입력에 aria-invalid · 오류 연결이 붙어 있어야 화면 읽기 프로그램이 오류까지 읽는다
    flushSync(() => {
      setErrors(found);
      setFormError(null);
    });
    const first = firstErrorField(LOGIN_FIELDS, found);
    if (first) {
      focusField(formRef.current, first);
      return;
    }

    submitting.current = true;
    startTransition(async () => {
      try {
        const { accessToken } = await requestLogin({
          email: values.email.trim(),
          password: values.password,
          rememberMe,
        });
        await startSession(accessToken, quoteNoFromNext(next));
        // 성공이면 useSignedInRedirect가 옮기고, 그동안 버튼은 계속 잠가 둔다.
        // 실패해 이 화면에 머물면 다시 입력하지 않게 비밀번호를 그대로 둔다
        if (useSessionStore.getState().status === 'authenticated') {
          setValues(withoutPassword);
          return;
        }
        setFormError(LOGIN_FAILED_MESSAGE);
      } catch (error) {
        const failure = loginFailure(error);
        flushSync(() => {
          if (failure.field) setErrors({ [failure.field]: failure.message });
          else setFormError(failure.message);
        });
        const target = failure.field ?? failure.focus;
        if (target) focusField(formRef.current, target);
      }
      submitting.current = false;
    });
  };

  return (
    <AuthCard mode="login" next={next}>
      {notice && (
        <p className="flex items-start gap-2 rounded-field bg-info-bg px-3 py-2.5 text-label">
          <Info
            className="mt-0.5 size-4 shrink-0 text-info"
            aria-hidden="true"
          />
          {/* 두 문장이면(비밀번호를 바꾼 뒤) 문장마다 줄을 바꾼다 (docs/ui-rules.md 6.3) */}
          <Sentences text={notice} />
        </p>
      )}

      {/* 화면이 준비되기 전에 제출돼도 비밀번호가 주소(GET)에 붙지 않게 POST로 둔다 */}
      <form
        ref={formRef}
        method="post"
        noValidate
        onSubmit={submit}
        className="grid gap-5"
      >
        <Field label="이메일" error={errors.email}>
          <Input
            name="email"
            type="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="name@company.com"
            value={values.email}
            onChange={change('email')}
          />
        </Field>
        {/* 길이 규칙(8자 이상)은 가입에서만 안내한다 (docs/screens.md 5장 13번) */}
        <Field label="비밀번호" error={errors.password}>
          <PasswordInput
            name="password"
            autoComplete="current-password"
            value={values.password}
            onChange={change('password')}
          />
        </Field>

        <label className="flex min-h-11 cursor-pointer items-center gap-2 justify-self-start text-label">
          <input
            type="checkbox"
            name="rememberMe"
            checked={rememberMe}
            onChange={(event) => setRememberMe(event.target.checked)}
            className="size-4 accent-primary"
          />
          로그인 유지
        </label>

        {formError && <FormAlert>{formError}</FormAlert>}

        <Button
          type="submit"
          variant="primary"
          loading={pending || signedIn}
          loadingText="로그인하는 중"
          // 아래 소셜 버튼과 같은 모양 (알약형 대신 모서리 12px)
          className={AUTH_BUTTON_SHAPE}
        >
          로그인
        </Button>
      </form>

      <div className="flex flex-wrap items-center justify-between gap-3 text-label text-muted-foreground">
        <Link
          href={PASSWORD_RESET_PATH}
          className="inline-flex min-h-11 items-center underline-offset-4 hover:text-foreground hover:underline"
        >
          비밀번호 찾기
        </Link>
        <Link
          href={signupHref(next)}
          className="inline-flex min-h-11 items-center underline-offset-4 hover:text-foreground hover:underline"
        >
          회원가입
        </Link>
      </div>

      <SocialSignIn action="로그인" />
    </AuthCard>
  );
}
