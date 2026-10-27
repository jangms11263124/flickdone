'use client';

import {
  useId,
  useRef,
  useState,
  useTransition,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Check } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { requestSignup, type AuthSession } from '../api/auth-api';
import { useSignedInRedirect } from '../hooks/use-signed-in-redirect';
import { startSession, useSessionStore } from '../stores/session-store';
import { SIGNED_UP_MESSAGE, signupFailure } from '../utils/auth-error-message';
import {
  EMPTY_SIGNUP,
  SIGNUP_FIELDS,
  firstErrorField,
  passwordsMatch,
  toSignupBody,
  validateSignup,
  type FieldErrors,
  type SignupField,
  type SignupValues,
} from '../utils/auth-validation';
import { focusField } from '../utils/focus-field';
import { loginHref } from '../utils/login-redirect';
import { AuthCard, FormAlert } from './auth-card';
import { PrivacyConsent } from './privacy-consent';
import { SocialSignIn } from './social-sign-in';

type TextField = 'email' | 'password' | 'passwordConfirm' | 'companyName';
type Agreement = 'agreeTerms' | 'agreePrivacy';

const AGREEMENTS: readonly { name: Agreement; label: string }[] = [
  { name: 'agreeTerms', label: '[필수] 서비스 이용약관' },
  { name: 'agreePrivacy', label: '[필수] 개인정보 수집 · 이용' },
];

/**
 * 01-2 회원가입 (F3-01). 가입하면 바로 로그인 상태가 되어(docs/api.md 2장) 돌아갈 주소나 견적 시작으로 간다.
 * 약관 동의는 화면에서만 확인한다. 가입 API에 받을 칸이 없어 서버 저장 여부는 BE와 확인 중이다 (S15P31D110-125)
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
  const [emailTaken, setEmailTaken] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  // 가입은 됐는데 로그인 상태를 불러오지 못함. 다시 가입하지 않도록 버튼을 잠근다
  const [signedUp, setSignedUp] = useState(false);
  const [pending, startTransition] = useTransition();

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
        setEmailTaken(false);
        clearErrors('email');
      } else if (field === 'companyName') {
        clearErrors('companyName');
      } else {
        // 두 칸 중 하나를 고치면 "서로 달라요"도 다시 확인해야 하므로 함께 지운다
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
      setEmailTaken(false);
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
          flushSync(() => {
            setErrors({ [field]: failure.message });
            setEmailTaken(failure.emailTaken === true);
          });
          focusError(field);
        } else {
          setFormError(failure.message);
        }
        submitting.current = false;
        return;
      }
      try {
        await startSession(session.accessToken);
        // 성공이면 useSignedInRedirect가 옮기고, 그동안 버튼은 계속 잠가 둔다
        if (useSessionStore.getState().status === 'authenticated') return;
      } catch {
        // 아래에서 로그인으로 안내한다
      }
      setSignedUp(true);
    });
  };

  const emailError: ReactNode = emailTaken ? (
    <>
      {errors.email}{' '}
      <Link
        href={loginHref(next)}
        className="font-semibold underline underline-offset-2"
      >
        로그인
      </Link>
      해 주세요. 비밀번호 찾기는 준비 중이에요.
    </>
  ) : (
    errors.email
  );
  const allAgreed = values.agreeTerms && values.agreePrivacy;

  return (
    <AuthCard mode="signup" next={next}>
      <form ref={formRef} noValidate onSubmit={submit} className="grid gap-5">
        <Field label="이메일" error={emailError}>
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
        <Field label="비밀번호" description="8자 이상" error={errors.password}>
          <Input
            name="password"
            type="password"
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
          <Input
            name="passwordConfirm"
            type="password"
            autoComplete="new-password"
            value={values.passwordConfirm}
            onChange={change('passwordConfirm')}
          />
        </Field>
        <Field
          label={
            <>
              회사명
              <span className="font-normal text-muted-foreground">(선택)</span>
            </>
          }
          error={errors.companyName}
        >
          <Input
            name="companyName"
            autoComplete="organization"
            placeholder="개인이면 비워 두세요"
            value={values.companyName}
            onChange={change('companyName')}
          />
        </Field>

        <fieldset className="grid gap-1 rounded-field border border-border px-3.5 pt-1 pb-3">
          <legend className="px-1.5 text-label font-semibold">약관 동의</legend>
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
          className="w-full"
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
