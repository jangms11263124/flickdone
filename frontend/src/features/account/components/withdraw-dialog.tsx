'use client';

import {
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type ComponentProps,
  type FormEvent,
} from 'react';
import { flushSync } from 'react-dom';
import Link from 'next/link';
import { CircleCheck } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { PasswordInput } from '@/components/ui/password-input';
import { Sentences } from '@/components/ui/sentences';
import { withdrawAccount } from '@/features/auth/api/auth-api';
import { FormAlert } from '@/features/auth/components/auth-card';
import { endWithdrawnSession } from '@/features/auth/stores/session-store';
import { currentPasswordError } from '@/features/auth/utils/auth-validation';
import { focusField } from '@/features/auth/utils/focus-field';
import { useResetMail } from '../hooks/use-reset-mail';
import {
  withdrawFailure,
  type WithdrawBlock,
} from '../utils/account-error-message';

/** 탈퇴를 마치면 홈으로 새로 연다. 메모리에 남은 앞 사용자의 화면 상태도 함께 지운다 */
const leaveToHome = () => globalThis.location.replace('/');

/** 무엇이 지워지고 무엇이 남는지. 계정 정보 · 다시 가입까지 알려 되돌릴 수 없는 결정 전에 망설이지 않게 한다 (docs/api.md 2장 DELETE /me) */
const WITHDRAW_DESCRIPTION =
  '이름 · 연락처와 주문하지 않은 견적 · 파일이 지워져요. 되돌릴 수 없지만 주문 기록은 남아요. 같은 이메일로 다시 가입할 수 있어요.';

// 휴대폰은 두 버튼을 같은 폭으로 나눈다. 내 정보 고치기 폼의 취소 · 저장과 같은 자리 (docs/ui-rules.md 7.2)
const FOOTER_CLASS = 'max-md:grid max-md:grid-cols-2';

/**
 * 탈퇴 (DELETE /me). 화면의 '탈퇴하기'(글자 버튼)로 열고, 비밀번호를 다시 받아 대화상자의 '탈퇴하기'(위험 버튼)로 보낸다.
 * 성공하면 로그아웃하고 홈으로 간다. 비밀번호가 틀리면 칸 아래에 알리고 재설정 메일을 받을 수 있게 한다.
 * 끝나지 않은 주문 · 환불 · 검토 중 견적(409)이면 다시 눌러도 같은 결과라 비밀번호 칸과 탈퇴 버튼을 거두고,
 * 무엇 때문인지와 볼 곳만 남긴다. 닫았다 다시 열면 처음부터
 */
export function WithdrawDialog({ email }: Readonly<{ email: string }>) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // 보내는 중 · 떠나는 중에는 닫지 않는다. 닫으면 안의 폼이 사라져 다시 열 때 처음 상태로 돌아간다
  const changeOpen = (next: boolean) => {
    if (!busy) setOpen(next);
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button
          variant="quiet"
          className="-mr-3 justify-self-end px-3 max-md:px-3"
        >
          탈퇴하기
        </Button>
      </DialogTrigger>
      <DialogContent>
        <WithdrawForm email={email} onBusyChange={setBusy} />
      </DialogContent>
    </Dialog>
  );
}

function WithdrawForm({
  email,
  onBusyChange,
}: Readonly<{ email: string; onBusyChange: (busy: boolean) => void }>) {
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  // 같은 틱에 두 번 제출돼도 요청은 하나만 (버튼이 잠기기 전)
  const submitting = useRef(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [alert, setAlert] = useState<string | null>(null);
  const [block, setBlock] = useState<WithdrawBlock | null>(null);
  // 서버가 비밀번호가 틀렸다고 한 적이 있다. 그 뒤로는 재설정 메일 받기를 칸 아래에 둔다
  const [wrongPassword, setWrongPassword] = useState(false);
  // 탈퇴를 마치고 홈으로 떠나는 중. 페이지가 바뀔 때까지 버튼을 처리 중으로 둔다
  const [leaving, setLeaving] = useState(false);
  const [pending, startTransition] = useTransition();
  const busy = pending || leaving;
  // 칸에 붙일 수 없는 실패(409 · 연결 오류 등) 횟수. 처리 중에 꺼진 버튼에서 잃은 포커스를 되돌린다
  const [failures, setFailures] = useState(0);
  const blockLinkRef = useRef<HTMLAnchorElement>(null);
  const submitButtonRef = useRef<HTMLButtonElement>(null);

  const focusPassword = () => focusField(formRef.current, 'password');

  // 버튼이 다시 켜지면 다시 누를 수 있는 탈퇴하기로, 막혔으면(409) 그 항목을 볼 곳으로 보낸다.
  // 기다리는 동안 고객이 옮긴 포커스는 빼앗지 않는다(잃어버린 때만)
  useEffect(() => {
    if (failures === 0 || busy) return;
    // 꺼진 버튼에서 잃은 포커스는 body나(브라우저) 대화상자 틀(Radix 포커스 가두기)로 간다
    const active = document.activeElement;
    const lost =
      !active ||
      active === document.body ||
      active.getAttribute('role') === 'dialog';
    if (!lost) return;
    (block ? blockLinkRef : submitButtonRef).current?.focus();
  }, [failures, busy, block]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current || block) return;
    const found = currentPasswordError(password);
    // 포커스를 옮기기 전에 입력에 aria-invalid · 오류 연결이 붙어 있어야 화면 읽기 프로그램이 오류까지 읽는다
    flushSync(() => {
      setError(found);
      setAlert(null);
    });
    if (found) {
      focusPassword();
      return;
    }

    submitting.current = true;
    onBusyChange(true);
    startTransition(async () => {
      try {
        await withdrawAccount({ password });
        setLeaving(true);
        endWithdrawnSession(leaveToHome);
        return;
      } catch (failed) {
        const failure = withdrawFailure(failed);
        flushSync(() => {
          if (failure.kind === 'field') {
            // 칸 오류는 늘 틀린 비밀번호다(빈 값은 보내기 전에 막는다)
            setError(failure.message);
            setWrongPassword(true);
          } else if (failure.kind === 'block') setBlock(failure.block);
          else setAlert(failure.message);
          if (failure.kind !== 'field') setFailures((count) => count + 1);
        });
        if (failure.kind === 'field') focusPassword();
      }
      submitting.current = false;
      onBusyChange(false);
    });
  };

  // 409: 다시 눌러도 같은 결과라 비밀번호 칸과 위험 버튼을 거두고, 이유와 볼 곳만 남긴다.
  // 고객이 잘못한 것이 아니라 오류 상자(빨강) 대신 본문 글로 알리고, 볼 곳을 주 버튼으로 둔다
  if (block) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>지금은 탈퇴할 수 없어요</DialogTitle>
          {/* 이유가 대화상자의 설명이다. 제목과 함께 읽히고, 바뀐 순간에도 읽히게 alert로 둔다 */}
          <DialogDescription asChild>
            <BlockNotice block={block} />
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className={FOOTER_CLASS}>
          <DialogClose asChild>
            <Button>닫기</Button>
          </DialogClose>
          <Link
            ref={blockLinkRef}
            href={block.link.href}
            className={buttonVariants({ variant: 'primary' })}
          >
            {block.link.label}
          </Link>
        </DialogFooter>
      </>
    );
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>탈퇴할까요?</DialogTitle>
        {/* 문장마다 줄을 바꾼다. 데스크톱에서 한 문장이 한 줄에 들도록 짧게 나눴다 */}
        <DialogDescription>
          <Sentences text={WITHDRAW_DESCRIPTION} />
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <form
          ref={formRef}
          id={formId}
          method="post"
          noValidate
          onSubmit={submit}
          className="grid gap-4 pb-1"
        >
          <div className="grid gap-1">
            <Field label="비밀번호" error={error}>
              <PasswordInput
                name="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setError(undefined);
                  setAlert(null);
                }}
              />
            </Field>
            {/* 서버가 틀렸다고 한 뒤에만 보인다. 잊어서 틀린 고객이 화면을 떠나지 않고 재설정 메일을 받는다 */}
            {wrongPassword && <ForgotPassword email={email} />}
          </div>
          {alert && <FormAlert>{alert}</FormAlert>}
        </form>
      </DialogBody>
      <DialogFooter className={FOOTER_CLASS}>
        <DialogClose asChild>
          <Button disabled={busy}>돌아가기</Button>
        </DialogClose>
        <Button
          ref={submitButtonRef}
          type="submit"
          form={formId}
          variant="danger"
          loading={busy}
          loadingText="탈퇴하는 중"
        >
          탈퇴하기
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * 비밀번호를 잊었을 때 재설정 메일 받기 (POST /auth/password-reset, 지금 이메일).
 * 보내면 같은 자리에 보냈다는 안내를 두고, 알림 영역은 처음부터 둬 화면 읽기 프로그램이 읽게 한다
 */
function ForgotPassword({ email }: Readonly<{ email: string }>) {
  const { send, pending, sent, error } = useResetMail(email);
  return (
    <div className="grid justify-items-start gap-1">
      {sent === 0 && (
        <Button
          variant="quiet"
          size="sm"
          loading={pending}
          loadingText="보내는 중"
          onClick={send}
          className="-ml-4"
        >
          비밀번호 재설정 메일 받기
        </Button>
      )}
      <p
        role="status"
        className="text-label text-muted-foreground empty:hidden"
      >
        {sent > 0 && (
          <span className="inline-flex items-start gap-1.5">
            <CircleCheck
              className="mt-0.5 size-4 shrink-0 text-success"
              aria-hidden="true"
            />
            메일을 보냈어요. 1시간 안에 링크에서 바꿔주세요.
          </span>
        )}
      </p>
      {error && <FormAlert>{error}</FormAlert>}
    </div>
  );
}

/**
 * 탈퇴할 수 없는 이유(409 ACCOUNT_HAS_ACTIVE_ITEMS). 고객의 실수가 아니라 기다리면 풀리는 상태라
 * 빨간 오류 상자 대신 본문 글로 두고, 볼 곳은 대화상자 아래 주 버튼으로 둔다. 처음 그릴 때 읽히게 alert로 둔다
 */
function BlockNotice({
  block,
  ...props
}: Readonly<{ block: WithdrawBlock } & ComponentProps<'div'>>) {
  return (
    // asChild로 받은 설명 연결(id)을 붙인다. 설명 글씨(흐린 작은 글)를 이유에 맞게 덮어쓴다
    <div
      {...props}
      role="alert"
      className="mt-3 grid gap-1 text-body text-foreground"
    >
      <p className="font-semibold">{block.title}</p>
      <p className="text-muted-foreground">
        <Sentences text={block.message} />
      </p>
    </div>
  );
}
