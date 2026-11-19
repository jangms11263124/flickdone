'use client';

import {
  useEffect,
  useId,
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
import { loginPathFor, type LoginAudience } from '../utils/login-redirect';
import { AuthFrame, FormAlert } from './auth-card';

/** 계정이 있는지 알려 주지 않도록 이메일이 있든 없든 같은 안내를 보인다 (서버도 같은 202, docs/api.md 2장) */
export const RESET_MAIL_SENT_MESSAGE =
  '가입한 이메일이면 비밀번호를 바꿀 수 있는 링크를 보내드렸어요. 링크는 1시간 동안 쓸 수 있어요. 메일이 안 보이면 스팸함을 확인해주세요.';
/** 보낸 뒤 이만큼 기다려야 다시 받을 수 있다. 메일이 오기도 전에 여러 번 눌러 1시간 3번을 다 쓰지 않게 한다 */
export const RESEND_WAIT_SECONDS = 60;
/** 서버는 같은 이메일로 1시간에 3번까지만 보내고 그 뒤에도 같은 202라(docs/api.md 2장) 화면이 센다 */
export const MAX_RESET_MAILS = 3;
const HOUR_MS = 60 * 60 * 1000;

/** 지금부터 1시간 안에 그 주소로 보낸 횟수 */
const sentWithinHour = (times: readonly number[] | undefined, at: number) =>
  (times ?? []).filter((time) => at - time < HOUR_MS).length;
export const RESEND_LIMIT_MESSAGE = '메일은 1시간에 3번까지 받을 수 있어요.';

/**
 * 비밀번호 재설정 메일 요청 (`/password-reset`, 01 "비밀번호 찾기"에서 옴). 이메일을 넣으면 재설정 메일을 요청하고,
 * 폼 카드 대신 상자 없이 가운데에 "메일함을 확인해주세요" 안내를 보인다. 안내에서 같은 주소로 다시 받거나 주소를 고칠 수 있다.
 * 같은 이메일로 1시간에 3번까지만 보내지만 그 뒤에도 서버는 같은 응답이라, 이 화면에서 보낸 횟수를 세어 3번째 뒤에는 다시 받기를 잠그고
 * 알린다(새로고침 전에 보낸 것은 알 수 없다). 보낸 뒤 60초 동안은 다시 받기를 기다리게 한다.
 * audience는 '로그인으로 돌아가기'가 갈 로그인 창이다. 메일 링크가 어느 쪽 화면으로 갈지는 서버가 계정 역할로 정한다
 */
export function PasswordResetRequest({
  audience = 'customer',
}: Readonly<{ audience?: LoginAudience }>) {
  const formRef = useRef<HTMLFormElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const sentDescriptionId = useId();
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
  // 주소마다 이 화면에서 보낸 시각
  const [sentTimes, setSentTimes] = useState<Record<string, number[]>>({});
  // 다시 받을 수 있는 시각과 남은 시간을 그리는 지금 시각(1초마다)
  const [resendAt, setResendAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [pending, startTransition] = useTransition();

  // 안내 중인 주소가 1시간에 3번을 다 썼으면 그중 첫 번째로 보낸 지 1시간 뒤에 풀린다
  const recentTimes = (sentTo === null ? [] : (sentTimes[sentTo] ?? [])).slice(
    -MAX_RESET_MAILS,
  );
  const limitUntil =
    recentTimes.length === MAX_RESET_MAILS ? recentTimes[0] + HOUR_MS : 0;
  // 다시 받기를 기다리는 동안(60초 · 3번 제한)만 1초마다 남은 시간을 다시 그린다
  const unlockAt = Math.max(resendAt ?? 0, limitUntil);
  useEffect(() => {
    if (unlockAt <= Date.now()) return;
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= unlockAt) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [unlockAt]);

  const waitSeconds =
    resendAt === null ? 0 : Math.max(0, Math.ceil((resendAt - now) / 1000));
  const limitReached = now < limitUntil;
  const shownStatus = [
    resent && '메일을 다시 보냈어요.',
    limitReached && RESEND_LIMIT_MESSAGE,
  ]
    .filter(Boolean)
    .join(' ');
  const canResendAgain =
    resendAt !== null && waitSeconds === 0 && !limitReached && !resending;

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
        const sentAt = Date.now();
        setSentTimes((times) => ({
          ...times,
          [address]: [...(times[address] ?? []), sentAt],
        }));
        setNow(sentAt);
        setResendAt(sentAt + RESEND_WAIT_SECONDS * 1000);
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
    const showSent = () => {
      flushSync(() => {
        setSentTo(address);
        setResent(false);
      });
      // 폼이 사라지므로 바뀐 제목으로 포커스를 옮겨 안내부터 읽게 한다
      titleRef.current?.focus();
    };
    // 고치기로 돌아와 같은 주소를 다시 넣었는데 1시간에 3번을 이미 보냈으면, 서버가 보내지 않으므로 요청하지 않고
    // 안내로 돌아가 더 받을 수 없다고 알린다
    const at = Date.now();
    if (sentWithinHour(sentTimes[address], at) >= MAX_RESET_MAILS) {
      setNow(at);
      showSent();
      return;
    }
    request(address, showSent);
  };

  const resend = () => {
    if (submitting.current || !sentTo || waitSeconds > 0 || limitReached)
      return;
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
      href={loginPathFor(audience)}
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
        {/* 폼이 사라지며 제목으로 포커스가 오므로, 설명(1시간 · 스팸함)도 이어 읽히게 잇는다 (auth-notice와 같음) */}
        <h1
          ref={titleRef}
          id="auth-title"
          tabIndex={-1}
          aria-describedby={sentDescriptionId}
          className="mt-5 text-title font-semibold text-balance outline-none"
        >
          메일함을 확인해주세요
        </h1>
        <p
          id={sentDescriptionId}
          className="mt-1.5 text-label text-balance text-muted-foreground"
        >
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
          disabled={!resending && (waitSeconds > 0 || limitReached)}
          className="mt-3 w-full"
        >
          {waitSeconds > 0 && !limitReached
            ? `${waitSeconds}초 뒤 다시 받기`
            : '다시 받기'}
        </Button>
        {/* 다시 보낸 것 · 더 받을 수 없는 것을 화면 읽기 프로그램에도 알린다. 알림 영역은 늘 두고(숨겼다 보이면 읽지 않는 프로그램이 있다), 비었으면 높이 · 여백이 없다 */}
        {/* 새로 붙은 문장만 읽게 한다(다시 보낸 뒤 기다림이 끝나도 '다시 보냈어요'를 또 읽지 않게) */}
        <p
          role="status"
          aria-atomic="false"
          className="text-label text-muted-foreground"
        >
          {shownStatus && <span className="mt-2 block">{shownStatus}</span>}
          {/* 버튼 글자는 1초마다 바뀌어도 읽지 않으므로, 기다림이 끝나 누를 수 있게 된 순간만 화면 읽기 프로그램에 알린다 */}
          {canResendAgain && (
            <span className="sr-only">메일을 다시 받을 수 있어요.</span>
          )}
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
        가입한 이메일로 비밀번호를 바꿀 수 있는 링크를 보내드려요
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
            placeholder="name@example.com"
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
          className="w-full"
        >
          링크 받기
        </Button>
      </form>
      <p className="text-center">{backToLogin}</p>
    </AuthFrame>
  );
}
