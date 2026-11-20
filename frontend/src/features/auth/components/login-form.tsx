'use client';

import {
  useLayoutEffect,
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
import { Checkbox } from '@/components/ui/checkbox';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { requestLogin } from '../api/auth-api';
import { useHandedOverEmail } from '../hooks/use-handed-over-email';
import { useSignedInRedirect } from '../hooks/use-signed-in-redirect';
import { isApiError } from '@/lib/api';
import { startSession, useSessionStore } from '../stores/session-store';
import {
  INVALID_CREDENTIALS_MESSAGE,
  LOGIN_FAILED_MESSAGE,
  WRONG_AUDIENCE_MESSAGE,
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
  isLoginReason,
  loginPathFor,
  passwordResetPathFor,
  quoteNoFromNext,
  signupHref,
  type LoginAudience,
} from '../utils/login-redirect';
import {
  AuthCard,
  BackofficeAuthCard,
  FormAlert,
  FormNotice,
} from './auth-card';
import { SocialSignIn } from './social-sign-in';

/** 비밀번호만 비운다(이메일은 남긴다). 이미 비었으면 그대로 */
const withoutPassword = (current: LoginValues): LoginValues =>
  current.password ? { ...current, password: '' } : current;

/** 받지 않는 계정 알림 아래에 붙이는, 그 계정이 로그인할 창의 링크 이름 */
const OTHER_LOGIN_LABEL: Record<LoginAudience, string> = {
  customer: '관리자 로그인',
  backoffice: '고객 로그인',
};

/** 알림 아래 줄 링크. 줄 높이는 두고, 누르는 영역만 위아래로 넓힌다(44px) */
const ALERT_LINK_CLASS =
  'relative font-semibold underline underline-offset-4 after:absolute after:-inset-x-2 after:-inset-y-3.5';

/**
 * 01 로그인 (F3-01, F4-04). 이메일 · 비밀번호로 로그인하고 돌아갈 주소(next)나 역할별 기본 화면으로 보낸다.
 * 로그인 창은 둘이다. audience가 customer면 고객 로그인(/login), backoffice면 관리자 로그인(/backoffice/login)이고
 * 각자 자기 쪽 계정만 받는다. 다른 쪽 계정이면 로그인시키지 않고 맞는 로그인 창을 알린다.
 * 관리자 로그인은 가입 · 소셜 로그인 · 비회원 견적 가져오기가 없다(운영자 계정은 초대로만 만든다).
 * 비밀번호 찾기도 로그인 창마다 자기 쪽 재설정 화면으로 간다(passwordResetPathFor).
 * 비밀번호 찾기는 재설정 화면(/password-reset)으로 간다. 비밀번호 칸 오른쪽 위와, 이메일 · 비밀번호가 틀린 알림 아래에 둔다. 로그인 유지를 체크하면 14일 동안 로그인이 유지되고,
 * 체크하지 않으면 브라우저를 닫을 때 로그아웃된다(늦어도 하루 뒤, docs/api.md 2장 POST /auth/login).
 * 소셜 로그인(기업이 나중에 연결)은 붙일 때까지 숨긴다 (social-sign-in, docs/screens.md 4장 · 5장 15 · 90번)
 */
export function LoginForm({
  audience = 'customer',
}: Readonly<{ audience?: LoginAudience }>) {
  const searchParams = useSearchParams();
  const next = searchParams.get('next');
  const reasonParam = searchParams.get('reason');
  // 가입 화면으로 넘길 이유(review · view)만 거른다. 비밀번호 변경 등은 안내에만 쓴다
  const reason = isLoginReason(reasonParam) ? reasonParam : undefined;
  const signedIn = useSignedInRedirect(next);
  const notice = loginNotice(next, reasonParam);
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
        await startSession(
          accessToken,
          audience === 'customer' ? quoteNoFromNext(next) : null,
        );
        // 성공이면 useSignedInRedirect가 옮기고, 그동안 버튼은 계속 잠가 둔다.
        // 실패해 이 화면에 머물면 다시 입력하지 않게 비밀번호를 그대로 둔다
        if (useSessionStore.getState().status === 'authenticated') {
          setValues(withoutPassword);
          return;
        }
        setFormError(LOGIN_FAILED_MESSAGE);
      } catch (error) {
        // 다른 쪽 계정이면 서버가 쿠키를 주기 전에 거절한다(403). 그 브라우저의 다른 쪽 로그인은 그대로다
        if (isApiError(error, 'WRONG_LOGIN_AUDIENCE')) {
          // 맞는 비밀번호였으니 이 화면에 남기지 않는다
          setValues(withoutPassword);
          setFormError(WRONG_AUDIENCE_MESSAGE[audience]);
          submitting.current = false;
          return;
        }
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

  const backoffice = audience === 'backoffice';
  const Card = backoffice ? BackofficeAuthCard : LoginAuthCard;
  const otherAudience: LoginAudience = backoffice ? 'customer' : 'backoffice';

  return (
    <Card notice={notice}>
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
            placeholder="name@example.com"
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

        {/* 비밀번호 칸 바로 아래 한 줄: 왼쪽 로그인 상태 유지, 오른쪽 비밀번호 찾기 (4차 QA 12번).
            누르는 영역(44px)은 두고 비밀번호 칸과의 사이만 줄인다. 상자 위 여백이 칸 사이(20px)에 더해져 떠 보였다 (S15P31D110-380) */}
        <div className="-mt-3 flex items-center justify-between gap-4">
          <label className="flex min-h-11 cursor-pointer items-center gap-2 text-label">
            <Checkbox
              name="rememberMe"
              checked={rememberMe}
              onChange={(event) => setRememberMe(event.target.checked)}
            />
            로그인 상태 유지
          </label>
          <Link
            href={passwordResetPathFor(audience)}
            // 줄 높이는 두고, 누르는 영역만 위아래로 넓힌다(44px)
            className="relative text-label text-muted-foreground underline-offset-4 after:absolute after:-inset-x-2 after:-inset-y-3 hover:text-foreground hover:underline"
          >
            비밀번호 찾기
          </Link>
        </div>

        {formError && (
          <FormAlert
            action={
              // 알림 바로 아래에서 다음 할 일(비밀번호 찾기 · 맞는 로그인 창)을 누를 수 있게 한다
              formError === INVALID_CREDENTIALS_MESSAGE ? (
                <Link
                  href={passwordResetPathFor(audience)}
                  className={ALERT_LINK_CLASS}
                >
                  비밀번호 찾기
                </Link>
              ) : (
                formError === WRONG_AUDIENCE_MESSAGE[audience] && (
                  <Link
                    href={loginPathFor(otherAudience)}
                    className={ALERT_LINK_CLASS}
                  >
                    {OTHER_LOGIN_LABEL[audience]}
                  </Link>
                )
              )
            }
          >
            {formError}
          </FormAlert>
        )}

        <Button
          type="submit"
          variant="primary"
          loading={pending || signedIn}
          loadingText="로그인하는 중"
          className="w-full"
        >
          로그인
        </Button>
      </form>

      {!backoffice && (
        <>
          <SocialSignIn action="로그인" />

          <p className="text-center text-label text-muted-foreground">
            처음이세요?{' '}
            <Link
              href={signupHref(next, reason)}
              // 문장 안 링크라 줄 높이는 두고, 누르는 영역만 위아래로 넓힌다(44px). 물음과 붙어 보이지 않게 띄운다 (4차 QA 13번)
              className="relative ml-2 font-semibold text-foreground underline underline-offset-4 after:absolute after:-inset-x-2 after:-inset-y-3.5"
            >
              회원가입
            </Link>
          </p>
        </>
      )}
    </Card>
  );
}

/** 고객 로그인 카드. 안내(왜 로그인하는지 등)는 폼 위 파란 상자로 둔다. 관리자 로그인은 제목 아래 한 줄로 둔다 */
function LoginAuthCard({
  children,
  notice,
}: Readonly<{ children: ReactNode; notice: string | null }>) {
  return (
    <AuthCard mode="login">
      {notice && <FormNotice>{notice}</FormNotice>}
      {children}
    </AuthCard>
  );
}
