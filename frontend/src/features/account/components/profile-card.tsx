'use client';

import {
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { flushSync } from 'react-dom';
import { CircleCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { updateMe } from '@/features/auth/api/auth-api';
import { FormAlert } from '@/features/auth/components/auth-card';
import { updateSessionUser } from '@/features/auth/stores/session-store';
import type { SessionUser } from '@/features/auth/types/session';
import {
  firstErrorField,
  type FieldErrors,
} from '@/features/auth/utils/auth-validation';
import { focusField } from '@/features/auth/utils/focus-field';
import { profileSaveFailure } from '../utils/account-error-message';
import {
  NAME_MAX,
  PHONE_MAX,
  PROFILE_FIELDS,
  profilePatch,
  profileValues,
  validateProfile,
  type ProfileField,
  type ProfileValues,
} from '../utils/profile-form';

const SAVED_MESSAGE = '저장했어요';
/** 저장했다는 표시를 두는 시간. 계속 남으면 다음에 열었을 때도 방금 저장한 것처럼 보인다 */
const SAVED_VISIBLE_MS = 4000;

/**
 * 내 정보 카드: 이메일 · 이름 · 연락처를 보이고, '고치기'로 이름 · 연락처를 고쳐 저장한다(PATCH /me).
 * 이메일은 바꿀 수 없다. 회사명은 BE에 칸이 없어 두지 않는다 (docs/screens.md 5장 68번).
 * 고치는 동안 보기와 같은 자리에 입력 칸을 두고, 끝나면 '고치기'로 포커스를 돌려보낸다
 * (빈 항목의 '넣기'로 열고 저장하지 않고 닫으면 그 '넣기'로)
 */
export function ProfileCard({ user }: Readonly<{ user: SessionUser }>) {
  const titleId = useId();
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  // 빈 항목의 '넣기' 버튼. 그 버튼으로 열었다면 어느 칸이었는지(취소하면 그 버튼으로 돌아간다)
  const nameAddRef = useRef<HTMLButtonElement>(null);
  const phoneAddRef = useRef<HTMLButtonElement>(null);
  const openedFrom = useRef<ProfileField | null>(null);

  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), SAVED_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [saved]);

  // 빈 항목의 '넣기'로 열면 그 칸으로, '고치기'로 열면 이름 칸으로 간다
  const startEditing = (from?: ProfileField) => {
    const field = from ?? 'name';
    openedFrom.current = from ?? null;
    flushSync(() => {
      setEditing(true);
      setSaved(false);
    });
    focusField(formRef.current, field);
  };

  const finishEditing = (didSave: boolean) => {
    flushSync(() => {
      setEditing(false);
      setSaved(didSave);
    });
    // 저장하면 '넣기'가 사라지므로 '고치기'로. 취소면 연 버튼이 아직 있을 때 그리로
    const from = openedFrom.current;
    const opener =
      from === 'name'
        ? nameAddRef.current
        : from === 'phone'
          ? phoneAddRef.current
          : null;
    if (!didSave && opener) opener.focus();
    else editButtonRef.current?.focus();
  };

  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-4 rounded-card border border-border bg-card p-4 md:p-6"
    >
      {/* 고치기는 카드 머리 오른쪽에 둔다. 아래에 두면 값과 떨어져 홀로 뜨고 빈 줄이 생긴다.
          이름 · 연락처가 어디에 쓰이는지(주문의 받는 분 칸을 채움) 제목 아래에 짧게 알린다 */}
      <div className="grid gap-1.5">
        <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-2">
          <h2 id={titleId} className="mr-auto text-title font-semibold">
            기본 정보
          </h2>
          {!editing && (
            <>
              {saved && (
                <p
                  aria-hidden="true"
                  className="inline-flex items-center gap-1.5 text-label text-success"
                >
                  <CircleCheck className="size-4" />
                  {SAVED_MESSAGE}
                </p>
              )}
              <Button
                ref={editButtonRef}
                variant="secondary"
                size="sm"
                onClick={() => startEditing()}
                // 버튼만 훑어도 무엇을 고치는지 들리게 한다(보이는 '고치기'를 이름 안에 둔다)
                aria-label="기본 정보 고치기"
              >
                고치기
              </Button>
            </>
          )}
        </div>
        <p className="text-label text-muted-foreground">
          주문할 때 받는 분 이름 · 연락처로 채워요.
        </p>
      </div>
      {/* 처음부터 있는 알림 영역. 보기로 돌아오며 새로 그린 문구는 화면 읽기 프로그램이 놓칠 수 있다 */}
      <p role="status" className="sr-only">
        {saved ? SAVED_MESSAGE : ''}
      </p>
      {editing ? (
        <ProfileForm user={user} formRef={formRef} onDone={finishEditing} />
      ) : (
        <dl className="divide-y divide-border">
          <ProfileRow term="이메일">{user.email}</ProfileRow>
          <ProfileRow term="이름">
            {user.name ?? (
              <AddButton ref={nameAddRef} onClick={() => startEditing('name')}>
                이름 넣기
              </AddButton>
            )}
          </ProfileRow>
          <ProfileRow term="연락처">
            {user.phone ? (
              <span className="tabular-nums">{user.phone}</span>
            ) : (
              <AddButton
                ref={phoneAddRef}
                onClick={() => startEditing('phone')}
              >
                연락처 넣기
              </AddButton>
            )}
          </ProfileRow>
        </dl>
      )}
    </section>
  );
}

/**
 * 보기 한 줄: 왼쪽 이름, 오른쪽 값. 휴대폰(sm 미만)은 이름 아래에 값을 둬 긴 이메일도 한 줄에 들게 하고,
 * 그래도 넘치면(띄어쓰기 없는 긴 이름 · 이메일) 낱말 단위 줄바꿈(keep-all)과 상관없이 칸 안에서 끊는다
 */
function ProfileRow({
  term,
  children,
}: Readonly<{ term: string; children: ReactNode }>) {
  return (
    <div className="grid min-h-12 gap-1 py-3 sm:grid-cols-[7rem_minmax(0,1fr)] sm:items-center sm:gap-3 sm:py-2">
      <dt className="text-label text-muted-foreground">{term}</dt>
      <dd className="text-body wrap-anywhere">{children}</dd>
    </div>
  );
}

/**
 * 비어 있는 항목. '없음'으로 막히지 않게 바로 채우러 가는 버튼을 둔다(고치기를 열고 그 칸으로).
 * 채워 두면 주문할 때 받는 분 칸이 채워진다(카드 설명)
 */
function AddButton({
  ref,
  onClick,
  children,
}: Readonly<{
  ref: RefObject<HTMLButtonElement | null>;
  onClick: () => void;
  children: ReactNode;
}>) {
  return (
    <Button ref={ref} variant="soft" size="sm" onClick={onClick}>
      {children}
    </Button>
  );
}

function ProfileForm({
  user,
  formRef,
  onDone,
}: Readonly<{
  user: SessionUser;
  formRef: RefObject<HTMLFormElement | null>;
  /** 끝남. 저장했으면 true, 바뀐 것 없이 닫거나 취소했으면 false */
  onDone: (saved: boolean) => void;
}>) {
  // 같은 틱에 두 번 제출돼도 요청은 하나만 (버튼이 잠기기 전)
  const submitting = useRef(false);
  // 고치기를 연 때의 값. 고객이 바꾼 칸만 보낸다. 그사이 다시 받은 정보(다른 탭에서 고침)로 비교하면
  // 손대지 않은 칸도 바뀐 것으로 보여 연 때의 옛 값으로 덮어쓴다
  const [opened] = useState(() => ({ name: user.name, phone: user.phone }));
  const [values, setValues] = useState<ProfileValues>(() =>
    profileValues(opened),
  );
  const [errors, setErrors] = useState<FieldErrors<ProfileField>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  // 칸에 붙일 수 없는 실패 횟수. 처리 중에 꺼져 포커스를 잃은 저장 버튼으로 다시 켜지면 돌려보낸다
  const [alerts, setAlerts] = useState(0);
  const saveButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (alerts === 0 || pending) return;
    const active = document.activeElement;
    if (!active || active === document.body) saveButtonRef.current?.focus();
  }, [alerts, pending]);

  const change =
    (field: ProfileField) => (event: ChangeEvent<HTMLInputElement>) => {
      const { value } = event.target;
      setValues((current) => ({ ...current, [field]: value }));
      setErrors((current) => ({ ...current, [field]: undefined }));
      // 고친 입력에는 지난 제출의 실패 알림이 맞지 않는다
      setFormError(null);
    };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current) return;
    const found = validateProfile(values, opened);
    // 포커스를 옮기기 전에 입력에 aria-invalid · 오류 연결이 붙어 있어야 화면 읽기 프로그램이 오류까지 읽는다
    flushSync(() => {
      setErrors(found);
      setFormError(null);
    });
    const first = firstErrorField(PROFILE_FIELDS, found);
    if (first) {
      focusField(formRef.current, first);
      return;
    }
    // 바뀐 것이 없으면 보내지 않고 닫는다 (빈 본문은 서버가 400으로 거절한다)
    const patch = profilePatch(opened, values);
    if (!patch) {
      onDone(false);
      return;
    }

    submitting.current = true;
    startTransition(async () => {
      try {
        updateSessionUser(await updateMe(patch));
        onDone(true);
        return;
      } catch (error) {
        const failure = profileSaveFailure(error);
        flushSync(() => {
          if (failure.field) setErrors({ [failure.field]: failure.message });
          else {
            setFormError(failure.message);
            setAlerts((count) => count + 1);
          }
        });
        if (failure.field) focusField(formRef.current, failure.field);
      }
      submitting.current = false;
    });
  };

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={submit}
      // Esc로 취소한다(저장하는 중에는 취소 버튼처럼 막는다). 대화상자가 아니라 다른 곳의 Esc와 겹치지 않는다
      onKeyDown={(event) => {
        // 한글 조합 중의 Esc는 조합만 끝낸다(입력을 버리지 않는다)
        if (
          event.key === 'Escape' &&
          !event.nativeEvent.isComposing &&
          !pending
        ) {
          event.preventDefault();
          onDone(false);
        }
      }}
      className="grid gap-5"
    >
      {/* 바꿀 수 없는 이메일은 입력 칸으로 두지 않고 보기와 같은 줄로 둔다 */}
      <dl className="border-b border-border pb-1">
        <ProfileRow term="이메일">{user.email}</ProfileRow>
      </dl>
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
          maxLength={PHONE_MAX}
          placeholder="010-1234-5678"
          value={values.phone}
          onChange={change('phone')}
        />
      </Field>

      {formError && <FormAlert>{formError}</FormAlert>}

      {/* 휴대폰은 두 버튼을 같은 폭으로 나눈다 (docs/ui-rules.md 7.2). 같은 폭에 글자 버튼을 두면 저장만 무거워 보여 취소는 테두리 */}
      <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end sm:gap-3">
        <Button disabled={pending} onClick={() => onDone(false)}>
          취소
        </Button>
        <Button
          ref={saveButtonRef}
          type="submit"
          variant="primary"
          loading={pending}
          loadingText="저장하는 중"
        >
          저장
        </Button>
      </div>
    </form>
  );
}
