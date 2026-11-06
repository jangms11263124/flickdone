'use client';

import {
  useLayoutEffect,
  useRef,
  useState,
  useTransition,
  type ChangeEvent,
  type FormEvent,
  type RefObject,
} from 'react';
import { flushSync } from 'react-dom';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CircleCheck, MailX, type LucideIcon } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import { resetPassword } from '../api/auth-api';
import { recheckSession, useSessionStore } from '../stores/session-store';
import {
  RESET_LINK_INVALID,
  resetPasswordFailure,
} from '../utils/auth-error-message';
import {
  NEW_PASSWORD_FIELDS,
  firstErrorField,
  validateNewPassword,
  type FieldErrors,
  type NewPasswordField,
  type NewPasswordValues,
} from '../utils/auth-validation';
import { focusField } from '../utils/focus-field';
import {
  LOGIN_PATH,
  PASSWORD_RESET_PATH,
  homePathFor,
  loginAfterPasswordChangeHref,
} from '../utils/login-redirect';
import { AuthFrame, FormAlert } from './auth-card';
import { NewPasswordFields } from './new-password-fields';

/** 새 비밀번호 두 칸을 비운다. 이미 비었으면 그대로 */
const withoutPasswords = (current: NewPasswordValues): NewPasswordValues =>
  current.password || current.passwordConfirm
    ? { password: '', passwordConfirm: '' }
    : current;

/**
 * 재설정 메일 링크(`/password-reset?token=…`)로 와서 새 비밀번호를 정한다. 바꾸면 로그인 화면으로 보내고
 * 로그인 화면은 "비밀번호를 바꿨어요"를 안내한다. 링크는 1시간 동안 한 번만 쓸 수 있다 (docs/api.md 2장).
 * 링크를 쓸 수 없으면(400 TOKEN_INVALID) 폼 대신 메일을 다시 받으라는 안내를 보인다.
 * 다른 계정으로 로그인한 채 바꿨으면 로그인 화면이 그 사람을 바로 다른 화면으로 보내 안내를 못 보므로, 여기서 바꿨다고 알린다(docs/screens.md 5장 66번).
 * 토큰이 맞는지 미리 묻는 API가 없어서 이 안내는 제출한 뒤에 나온다
 */
export function PasswordResetChange({ token }: Readonly<{ token: string }>) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const noticeTitleRef = useRef<HTMLHeadingElement>(null);
  // 같은 틱에 두 번 제출돼도 요청은 하나만 (버튼이 잠기기 전). 바꾼 뒤에는 로그인으로 옮겨 갈 때까지 잠가 둔다
  const submitting = useRef(false);
  const [values, setValues] = useState<NewPasswordValues>({
    password: '',
    passwordConfirm: '',
  });
  const [errors, setErrors] = useState<FieldErrors<NewPasswordField>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [linkInvalid, setLinkInvalid] = useState(false);
  const [changed, setChanged] = useState(false);
  // 다른 계정으로 로그인한 채 바꿈. 그 사람의 기본 화면 주소를 두고 바꿨다는 안내를 보인다
  const [signedInHome, setSignedInHome] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  // 다른 화면으로 옮겨도 이 화면은 숨은 채 DOM에 남으므로(cacheComponents · Activity) 바꾸면 옮기기 전에(submit),
  // 링크 · 뒤로 가기로 떠나면 숨을 때 새 비밀번호 두 칸을 비운다 (login-form과 같음)
  useLayoutEffect(() => () => setValues(withoutPasswords), []);

  const change =
    (field: NewPasswordField) => (event: ChangeEvent<HTMLInputElement>) => {
      const { value } = event.target;
      setValues((current) => ({ ...current, [field]: value }));
      // 두 칸 중 하나를 고치면 "똑같이 입력해주세요"도 다시 확인해야 하므로 함께 지운다. 지난 제출의 실패 알림도 맞지 않는다
      setErrors({});
      setFormError(null);
    };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current) return;
    const found = validateNewPassword(values);
    // 포커스를 옮기기 전에 입력에 aria-invalid · 오류 연결이 붙어 있어야 화면 읽기 프로그램이 오류까지 읽는다
    flushSync(() => {
      setErrors(found);
      setFormError(null);
    });
    const first = firstErrorField(NEW_PASSWORD_FIELDS, found);
    if (first) {
      focusField(formRef.current, first);
      return;
    }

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
          const { field } = failure;
          flushSync(() => {
            if (field) setErrors({ [field]: failure.message });
            else setFormError(failure.message);
          });
          if (field) focusField(formRef.current, field);
        }
        submitting.current = false;
        return;
      }
      // 바꿨으면 입력한 새 비밀번호는 더 쓰지 않는다. 실패해 이 화면에 머물면 위에서 그대로 둔다
      setChanged(true);
      setValues(withoutPasswords);
      // 로그인한 채 그 계정을 바꿨으면 서버가 로그인을 폐기했다. 로그인 화면이 옛 상태로 다른 화면에 보내지 않게 먼저 확인한다
      await recheckSession();
      const { status, user } = useSessionStore.getState();
      if (status === 'authenticated' && user) {
        flushSync(() => setSignedInHome(homePathFor(user.role)));
        noticeTitleRef.current?.focus();
        return;
      }
      router.replace(loginAfterPasswordChangeHref());
    });
  };

  if (linkInvalid) {
    return (
      <ResetNotice
        titleRef={noticeTitleRef}
        icon={MailX}
        title="링크를 쓸 수 없어요"
        description="재설정 메일을 다시 받아주세요"
        action={{ href: PASSWORD_RESET_PATH, label: '메일 다시 받기' }}
      />
    );
  }
  if (signedInHome) {
    return (
      <ResetNotice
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
        새 비밀번호 설정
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
          // 소셜 버튼이 없어 알약형 그대로 둔다(모서리 12px는 01 · 01-2 제출 버튼만, docs/ui-rules.md 2.4)
          className="w-full"
        >
          비밀번호 바꾸기
        </Button>
      </form>
    </AuthFrame>
  );
}

/**
 * 폼 자리를 대신하는 안내(링크 오류 · 다른 계정으로 로그인한 채 바꿈). 할 일이 버튼 하나라 꽉 찬 파랑으로 두고,
 * 아래에 빠져나갈 글자 링크(로그인)를 둔다. 배치는 05 불러오기 실패(quote-load-error)와 같다 (docs/ui-rules.md 2.1 · 2.3 · 3.4).
 * 제출한 뒤에 나타나 폼이 사라지므로 제목으로 포커스를 옮기고, 제목에 설명을 이어 함께 읽힌다.
 * role="alert"를 더하면 같은 안내를 두 번 읽어 두지 않는다
 */
function ResetNotice({
  titleRef,
  icon: Icon,
  title,
  description,
  action,
  backToLogin = true,
}: Readonly<{
  titleRef: RefObject<HTMLHeadingElement | null>;
  icon: LucideIcon;
  title: string;
  description: string;
  action: { href: string; label: string };
  backToLogin?: boolean;
}>) {
  return (
    <section
      aria-labelledby="auth-title"
      className="mx-auto grid w-full max-w-sm justify-items-center text-center"
    >
      <span className="grid size-12 place-items-center rounded-full bg-secondary text-muted-foreground">
        <Icon className="size-6" aria-hidden="true" />
      </span>
      <h1
        ref={titleRef}
        id="auth-title"
        tabIndex={-1}
        aria-describedby="reset-notice-description"
        className="mt-5 text-title font-semibold text-balance outline-none"
      >
        {title}
      </h1>
      <p
        id="reset-notice-description"
        className="mt-1.5 text-label text-balance text-muted-foreground"
      >
        {description}
      </p>
      <div className="mt-6 grid justify-items-center gap-3">
        <Link
          href={action.href}
          className={buttonVariants({ variant: 'primary' })}
        >
          {action.label}
        </Link>
        {backToLogin && (
          <Link
            href={LOGIN_PATH}
            className="inline-flex min-h-11 items-center text-label text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
          >
            로그인으로 돌아가기
          </Link>
        )}
      </div>
    </section>
  );
}
