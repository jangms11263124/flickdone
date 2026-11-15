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
import { CircleAlert } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { formatPhoneInput, PHONE_MAX } from '@/shared/utils/phone';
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
  NAME_MAX,
  SIGNUP_FIELDS,
  agreedToAll,
  firstErrorField,
  toSignupBody,
  validateSignup,
  type FieldErrors,
  type SignupField,
  type SignupValues,
} from '../utils/auth-validation';
import { focusField } from '../utils/focus-field';
import { handOverLoginEmail } from '../utils/login-email';
import { loginNotice } from '../utils/login-notice';
import {
  isLoginReason,
  loginHref,
  quoteNoFromNext,
} from '../utils/login-redirect';
import { AuthCard, FormAlert, FormNotice } from './auth-card';
import { NewPasswordFields } from './new-password-fields';
import { PrivacyConsent } from './privacy-consent';
import { SocialSignIn } from './social-sign-in';

type TextField = 'email' | 'password' | 'passwordConfirm' | 'name' | 'phone';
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
 * 필수 약관 동의는 가입 요청에 함께 보내 서버가 동의 기록(시각 · 약관 버전)을 남긴다. 서버가 미동의로 거절하면
 * FE · BE가 어긋난 경우라 일반 실패 알림으로 보인다 (S15P31D110-206, docs/screens.md 5장 91번). 와이어프레임의 회사명(선택)은 정의서 F3-01에 없어 받지 않는다 (docs/screens.md 5장 16번).
 * 이름 · 연락처는 필수로 받는다 (2차 QA 24, 2026-11-14)
 */
export function SignupForm() {
  const searchParams = useSearchParams();
  const next = searchParams.get('next');
  const reasonParam = searchParams.get('reason');
  const reason = isLoginReason(reasonParam) ? reasonParam : undefined;
  // 만들던 견적에서 왔으면 로그인 화면과 같은 안내를 가입 말로 보인다(그 밖에는 안내하지 않는다)
  const notice = loginNotice(next, reason, 'signup');
  const signedIn = useSignedInRedirect(next);
  const agreementErrorId = useId();
  const termsDraftId = useId();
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
      const { value, selectionStart } = event.target;
      // 연락처는 끝에 이어 칠 때 하이픈을 넣는다(05-3 받는 분 연락처와 같음). 가운데를 고치면 커서가 튀지 않게 그대로 둔다
      const next =
        field === 'phone' &&
        (selectionStart === null || selectionStart === value.length)
          ? formatPhoneInput(value)
          : value;
      setValues((current) => ({ ...current, [field]: next }));
      if (field === 'email' || field === 'name' || field === 'phone') {
        clearErrors(field);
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
    // validateSignup이 이미 확인했다. 요청 본문(약관 둘 다 true)에 맞게 타입을 좁힌다
    if (!agreedToAll(values)) return;
    const body = toSignupBody(values);

    submitting.current = true;
    startTransition(async () => {
      let session: AuthSession;
      try {
        session = await requestSignup(body);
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
    <AuthCard mode="signup">
      {notice && <FormNotice>{notice}</FormNotice>}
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
                  href={loginHref(next, reason)}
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
            placeholder="name@example.com"
            value={values.email}
            onChange={change('email')}
          />
        </Field>
        <NewPasswordFields values={values} errors={errors} onChange={change} />
        {/* 이름 · 연락처는 필수다. 주문할 때 받는 분 · 연락처에 미리 채운다 (2차 QA 24) */}
        <Field label="이름" error={errors.name}>
          <Input
            name="name"
            autoComplete="name"
            maxLength={NAME_MAX}
            value={values.name}
            onChange={change('name')}
          />
        </Field>
        <Field label="연락처" error={errors.phone}>
          <Input
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            // 05-3 받는 분 연락처와 같은 안내. 예시 번호는 입력한 값처럼 보여 할 일만 적는다
            placeholder="숫자만 입력해도 돼요"
            maxLength={PHONE_MAX}
            value={values.phone}
            onChange={change('phone')}
          />
        </Field>

        {/* 카드 안에 상자를 또 두지 않는다. '모두 동의'가 묶음의 머리를 맡고 아래 구분선으로 항목과 나눈다.
            묶음 이름(약관 동의)은 화면 읽기 프로그램에만 읽힌다 (docs/ui-rules.md 3.8) */}
        <fieldset className="grid gap-1">
          <legend className="sr-only">약관 동의</legend>
          <label className="flex min-h-11 cursor-pointer items-center gap-2 border-b border-border pb-1 text-label font-semibold">
            <Checkbox
              checked={allAgreed}
              onChange={(event) =>
                agree({
                  agreeTerms: event.target.checked,
                  agreePrivacy: event.target.checked,
                })
              }
            />
            모두 동의
          </label>
          {AGREEMENTS.map(({ name, label }) => {
            const checkbox = (
              <label className="flex min-h-11 cursor-pointer items-center gap-2 text-label">
                <Checkbox
                  name={name}
                  checked={values[name]}
                  onChange={(event) => agree({ [name]: event.target.checked })}
                  aria-invalid={errors.agreements ? true : undefined}
                  // 이용약관은 전문이 아직 없다는 것도 화면 읽기 프로그램에 함께 읽힌다
                  aria-describedby={
                    [
                      name === 'agreeTerms' && termsDraftId,
                      errors.agreements && agreementErrorId,
                    ]
                      .filter(Boolean)
                      .join(' ') || undefined
                  }
                />
                {label}
              </label>
            );
            return name === 'agreePrivacy' ? (
              <PrivacyConsent key={name}>{checkbox}</PrivacyConsent>
            ) : (
              <div key={name} className="flex min-h-11 items-center gap-2">
                {checkbox}
                {/* 이용약관 전문은 아직 없다 (docs/screens.md 4장, docs/ui-rules.md 9.3). 누를 수 있어 보이지 않게 배지 없이 흐린 글자로 두고,
                    옆 '보기'와 같은 크기로 맞춘다 */}
                <span
                  id={termsDraftId}
                  className="ml-auto text-label text-muted-foreground"
                >
                  전문 준비 중
                </span>
              </div>
            );
          })}
          {errors.agreements && (
            // 다른 칸 오류(Field)처럼 색만으로 알리지 않도록 아이콘을 붙인다
            <p
              id={agreementErrorId}
              className="flex items-start gap-1.5 text-label text-danger"
            >
              <CircleAlert
                className="mt-0.5 size-4 shrink-0"
                aria-hidden="true"
              />
              <span>{errors.agreements}</span>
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
          href={loginHref(next, reason)}
          // 문장 안 링크라 줄 높이는 두고, 누르는 영역만 위아래로 넓힌다(44px). 로그인 화면과 같게 물음과 띄운다 (4차 QA 13번)
          className="relative ml-2 font-semibold text-foreground underline underline-offset-4 after:absolute after:-inset-x-2 after:-inset-y-3.5"
        >
          로그인
        </Link>
      </p>
    </AuthCard>
  );
}
