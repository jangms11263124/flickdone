'use client';

import {
  useId,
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
import { Check } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { requestSignup, type AuthSession } from '../api/auth-api';
import { useSignedInRedirect } from '../hooks/use-signed-in-redirect';
import { startSession, useSessionStore } from '../stores/session-store';
import {
  EMAIL_TAKEN_MESSAGE,
  SIGNED_UP_MESSAGE,
  signupFailure,
} from '../utils/auth-error-message';
import {
  EMPTY_SIGNUP,
  PASSWORD_MIN,
  SIGNUP_FIELDS,
  firstErrorField,
  passwordLongEnough,
  passwordsMatch,
  toSignupBody,
  validateSignup,
  type FieldErrors,
  type SignupField,
  type SignupValues,
} from '../utils/auth-validation';
import { focusField } from '../utils/focus-field';
import { handOverLoginEmail } from '../utils/login-email';
import { loginHref, quoteNoFromNext } from '../utils/login-redirect';
import { AUTH_BUTTON_SHAPE, AuthCard, FormAlert } from './auth-card';
import { PrivacyConsent } from './privacy-consent';
import { SocialSignIn } from './social-sign-in';

type TextField = 'email' | 'password' | 'passwordConfirm';
type Agreement = 'agreeTerms' | 'agreePrivacy';

const AGREEMENTS: readonly { name: Agreement; label: string }[] = [
  { name: 'agreeTerms', label: '[필수] 서비스 이용약관' },
  { name: 'agreePrivacy', label: '[필수] 개인정보 수집 · 이용' },
];

/** 비밀번호 두 칸만 비운다(이메일 · 약관 동의는 남긴다). 이미 비었으면 그대로 */
const withoutPasswords = (current: SignupValues): SignupValues =>
  current.password || current.passwordConfirm
    ? { ...current, password: '', passwordConfirm: '' }
    : current;

/**
 * 01-2 회원가입 (F3-01). 가입하면 바로 로그인 상태가 되어(docs/api.md 2장) 돌아갈 주소나 견적 시작으로 간다.
 * 약관 동의는 화면에서만 확인한다. 가입 API에 받을 칸이 없어 서버 저장 여부는 BE와 확인 중이다 (S15P31D110-125).
 * 와이어프레임의 회사명(선택)은 정의서 F3-01에 없어 받지 않는다 (docs/screens.md 5장 16번)
 */
export function SignupForm() {
  const next = useSearchParams().get('next');
  const signedIn = useSignedInRedirect(next);
  const agreementErrorId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  // 같은 틱에 두 번 제출돼도 요청은 하나만 (버튼이 잠기기 전)
  const submitting = useRef(false);
  const [values, setValues] = useState<SignupValues>(EMPTY_SIGNUP);
  const [errors, setErrors] = useState<FieldErrors<SignupField>>({});
  const [formError, setFormError] = useState<string | null>(null);
  // 가입은 됐는데 로그인 상태를 불러오지 못함. 다시 가입하지 않도록 버튼을 잠근다
  const [signedUp, setSignedUp] = useState(false);
  const [pending, startTransition] = useTransition();

  // 다른 화면으로 옮겨도 이 화면은 숨은 채 DOM에 남으므로 가입에 성공하면 옮기기 전에(submit),
  // 링크 · 뒤로 가기로 떠나면 숨을 때 비밀번호 두 칸을 비운다 (login-form과 같음)
  useLayoutEffect(() => () => setValues(withoutPasswords), []);

  // 고친 입력에는 지난 제출의 실패 알림도 맞지 않으므로 함께 지운다
  const clearErrors = (...fields: SignupField[]) => {
    setFormError(null);
    setErrors((current) => {
      const rest = { ...current };
      for (const field of fields) delete rest[field];
      return rest;
    });
  };

  const change =
    (field: TextField) => (event: ChangeEvent<HTMLInputElement>) => {
      const { value } = event.target;
      setValues((current) => ({ ...current, [field]: value }));
      if (field === 'email') {
        clearErrors('email');
      } else {
        // 두 칸 중 하나를 고치면 "똑같이 입력해주세요"도 다시 확인해야 하므로 함께 지운다
        clearErrors('password', 'passwordConfirm');
      }
    };

  const agree = (patch: Partial<Record<Agreement, boolean>>) => {
    setValues((current) => ({ ...current, ...patch }));
    clearErrors('agreements');
  };

  const focusError = (field: SignupField) => {
    // 약관 동의는 아직 체크하지 않은 첫 필수 항목으로
    const target =
      field === 'agreements'
        ? (AGREEMENTS.find(({ name }) => !values[name])?.name ?? 'agreeTerms')
        : field;
    focusField(formRef.current, target);
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current || signedIn || signedUp) return;
    const found = validateSignup(values);
    // 포커스를 옮기기 전에 입력에 aria-invalid · 오류 연결이 붙어 있어야 화면 읽기 프로그램이 오류까지 읽는다
    flushSync(() => {
      setErrors(found);
      setFormError(null);
    });
    const first = firstErrorField(SIGNUP_FIELDS, found);
    if (first) {
      focusError(first);
      return;
    }

    submitting.current = true;
    startTransition(async () => {
      let session: AuthSession;
      try {
        session = await requestSignup(toSignupBody(values));
      } catch (error) {
        const failure = signupFailure(error);
        if (failure.field) {
          const { field } = failure;
          flushSync(() => setErrors({ [field]: failure.message }));
          focusError(field);
        } else {
          setFormError(failure.message);
        }
        submitting.current = false;
        return;
      }
      try {
        await startSession(session.accessToken, quoteNoFromNext(next));
        // 성공이면 useSignedInRedirect가 옮기고, 그동안 버튼은 계속 잠가 둔다
        if (useSessionStore.getState().status === 'authenticated') {
          setValues(withoutPasswords);
          return;
        }
      } catch {
        // 아래에서 로그인으로 안내한다
      }
      setSignedUp(true);
    });
  };

  const allAgreed = values.agreeTerms && values.agreePrivacy;

  return (
    <AuthCard mode="signup" next={next}>
      {/* 화면이 준비되기 전에 제출돼도 비밀번호가 주소(GET)에 붙지 않게 POST로 둔다 */}
      <form
        ref={formRef}
        method="post"
        noValidate
        onSubmit={submit}
        className="grid gap-5"
      >
        <Field
          label="이메일"
          error={
            // 이미 가입한 이메일이면 다음에 할 일(로그인)을 바로 누를 수 있게 링크를 붙인다. 입력한 이메일과 돌아갈 주소는 그대로 넘긴다
            errors.email === EMAIL_TAKEN_MESSAGE ? (
              <>
                {EMAIL_TAKEN_MESSAGE}{' '}
                <Link
                  href={loginHref(next)}
                  onClick={() => handOverLoginEmail(values.email.trim())}
                  className="font-semibold underline underline-offset-4"
                >
                  로그인하기
                </Link>
              </>
            ) : (
              errors.email
            )
          }
        >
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
        <Field
          label="비밀번호"
          description={
            // 오류가 있으면 오류만 보인다(같은 말을 두 줄로 되풀이하지 않게). 길이를 채우면 비밀번호 확인 칸처럼 바로 알린다
            errors.password ? undefined : passwordLongEnough(
                values.password,
              ) ? (
              <span className="inline-flex items-center gap-1.5 text-success">
                <Check className="size-3.5" aria-hidden="true" />
                사용할 수 있는 비밀번호예요
              </span>
            ) : (
              `${PASSWORD_MIN}자 이상 입력해주세요`
            )
          }
          error={errors.password}
        >
          <PasswordInput
            name="password"
            autoComplete="new-password"
            value={values.password}
            onChange={change('password')}
          />
        </Field>
        <Field
          label="비밀번호 확인"
          description={
            passwordsMatch(values) && (
              <span className="inline-flex items-center gap-1.5 text-success">
                <Check className="size-3.5" aria-hidden="true" />
                비밀번호가 같아요
              </span>
            )
          }
          error={errors.passwordConfirm}
        >
          <PasswordInput
            name="passwordConfirm"
            // 보기 버튼을 위 칸과 구분한다("다시 입력한 비밀번호 보기")
            toggleName="다시 입력한 비밀번호"
            autoComplete="new-password"
            value={values.passwordConfirm}
            onChange={change('passwordConfirm')}
          />
        </Field>

        {/* 제목은 테두리 위가 아니라 상자 안에 둔다 (와이어프레임 01-2, 띄운 legend는 일반 칸처럼 놓인다) */}
        <fieldset className="grid gap-1 rounded-field border border-border px-3.5 py-3">
          <legend className="float-left mb-1 text-label font-semibold">
            약관 동의
          </legend>
          <label className="flex min-h-9 items-center gap-2 text-label font-semibold">
            <input
              type="checkbox"
              checked={allAgreed}
              onChange={(event) =>
                agree({
                  agreeTerms: event.target.checked,
                  agreePrivacy: event.target.checked,
                })
              }
              className="size-4 accent-primary"
            />
            모두 동의
          </label>
          {AGREEMENTS.map(({ name, label }) => {
            const checkbox = (
              <label className="flex items-center gap-2 text-label">
                <input
                  type="checkbox"
                  name={name}
                  checked={values[name]}
                  onChange={(event) => agree({ [name]: event.target.checked })}
                  aria-invalid={errors.agreements ? true : undefined}
                  aria-describedby={
                    errors.agreements ? agreementErrorId : undefined
                  }
                  className="size-4 accent-primary"
                />
                {label}
              </label>
            );
            return name === 'agreePrivacy' ? (
              <PrivacyConsent key={name}>{checkbox}</PrivacyConsent>
            ) : (
              <div key={name} className="flex min-h-9 items-center gap-2">
                {checkbox}
                {/* 이용약관 전문은 아직 없다 (docs/screens.md 4장) */}
                <span className="ml-auto flex items-center gap-1.5 text-caption text-muted-foreground">
                  보기
                  <Badge>준비 중</Badge>
                </span>
              </div>
            );
          })}
          {errors.agreements && (
            <p id={agreementErrorId} className="text-label text-danger">
              {errors.agreements}
            </p>
          )}
        </fieldset>

        {signedUp ? (
          <FormAlert>{SIGNED_UP_MESSAGE}</FormAlert>
        ) : (
          formError && <FormAlert>{formError}</FormAlert>
        )}

        <Button
          type="submit"
          variant="primary"
          loading={pending || signedIn}
          loadingText="가입하는 중"
          disabled={signedUp}
          // 아래 소셜 버튼과 같은 모양 (알약형 대신 모서리 12px)
          className={AUTH_BUTTON_SHAPE}
        >
          가입하기
        </Button>
      </form>

      <SocialSignIn action="가입" />

      <p className="text-center text-label text-muted-foreground">
        이미 계정이 있나요?{' '}
        <Link
          href={loginHref(next)}
          className="font-semibold text-foreground underline underline-offset-4"
        >
          로그인
        </Link>
      </p>
    </AuthCard>
  );
}
