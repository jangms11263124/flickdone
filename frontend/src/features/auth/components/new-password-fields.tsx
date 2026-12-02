'use client';

import type { ChangeEvent } from 'react';
import { Check, CircleX } from 'lucide-react';
import { Field } from '@/components/ui/field';
import { PasswordInput } from '@/components/ui/password-input';
import {
  PASSWORD_MIN,
  passwordLongEnough,
  passwordsDiffer,
  passwordsMatch,
  type FieldErrors,
  type NewPasswordField,
  type NewPasswordValues,
} from '../utils/auth-validation';

type NewPasswordFieldsProps = {
  values: NewPasswordValues;
  errors: FieldErrors<NewPasswordField>;
  onChange: (
    field: NewPasswordField,
  ) => (event: ChangeEvent<HTMLInputElement>) => void;
  /** 첫 칸 이름. 확인 칸은 뒤에 "확인"을 붙인다 (가입 "비밀번호", 재설정 "새 비밀번호") */
  label?: string;
};

/**
 * 새 비밀번호 · 비밀번호 확인 두 칸 (01-2 가입 · 비밀번호 재설정).
 * 첫 칸은 "8자 이상"을 안내하다가 길이를 채우면 바로 알리고, 확인 칸은 같으면 "비밀번호가 같아요", 다르면 "비밀번호가 달라요"를 보인다(4차 QA 14번).
 * 칸 이름(name)은 password · passwordConfirm이라 제출할 때 첫 오류 칸 포커스(focusField)가 그대로 찾는다
 */
export function NewPasswordFields({
  values,
  errors,
  onChange,
  label = '비밀번호',
}: Readonly<NewPasswordFieldsProps>) {
  return (
    <>
      <Field
        label={label}
        description={
          // 오류가 있으면 오류만 보인다(같은 말을 두 줄로 되풀이하지 않게). 길이를 채우면 비밀번호 확인 칸처럼 바로 알린다
          errors.password ? undefined : passwordHint(values.password)
        }
        error={errors.password}
      >
        <PasswordInput
          name="password"
          toggleName={label}
          autoComplete="new-password"
          value={values.password}
          onChange={onChange('password')}
        />
      </Field>
      <Field
        label={`${label} 확인`}
        description={
          // 제출 뒤 오류가 있으면 오류만 보인다(같은 말을 두 줄로 되풀이하지 않게)
          errors.passwordConfirm ? undefined : confirmHint(values)
        }
        error={errors.passwordConfirm}
      >
        <PasswordInput
          name="passwordConfirm"
          // 보기 버튼을 위 칸과 구분한다("다시 입력한 비밀번호 보기")
          toggleName={`다시 입력한 ${label}`}
          autoComplete="new-password"
          value={values.passwordConfirm}
          onChange={onChange('passwordConfirm')}
        />
      </Field>
    </>
  );
}

/** 첫 칸 안내: 길이를 채우면 바로 알리고, 아니면 최소 길이를 안내한다 */
function passwordHint(password: string) {
  if (passwordLongEnough(password))
    return <Satisfied>사용할 수 있는 비밀번호예요</Satisfied>;
  return `${PASSWORD_MIN}자 이상 입력해주세요`;
}

/** 확인 칸 안내: 같으면 같다고, 다르면 다르다고 알린다 */
function confirmHint(values: NewPasswordValues) {
  if (passwordsMatch(values)) return <Satisfied>비밀번호가 같아요</Satisfied>;
  return passwordsDiffer(values) && <Differ>비밀번호가 달라요</Differ>;
}

/** 제출 전 미리 알림. 색만으로 알리지 않도록 아이콘을 붙인다 */
function Differ({ children }: Readonly<{ children: string }>) {
  return (
    <span className="inline-flex items-center gap-1.5 text-danger">
      <CircleX className="size-3.5" aria-hidden="true" />
      {children}
    </span>
  );
}

function Satisfied({ children }: Readonly<{ children: string }>) {
  return (
    <span className="inline-flex items-center gap-1.5 text-success">
      <Check className="size-3.5" aria-hidden="true" />
      {children}
    </span>
  );
}
