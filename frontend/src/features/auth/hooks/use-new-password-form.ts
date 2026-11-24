'use client';

import { useLayoutEffect, useRef, useState, type ChangeEvent } from 'react';
import { flushSync } from 'react-dom';
import {
  NEW_PASSWORD_FIELDS,
  firstErrorField,
  validateNewPassword,
  type FieldErrors,
  type NewPasswordField,
  type NewPasswordValues,
} from '../utils/auth-validation';
import { focusField } from '../utils/focus-field';

/** 비밀번호 두 칸을 비운다. 이미 비었으면 그대로 */
const withoutPasswords = (current: NewPasswordValues): NewPasswordValues =>
  current.password || current.passwordConfirm
    ? { password: '', passwordConfirm: '' }
    : current;

/**
 * 메일 링크로 와서 새 비밀번호 두 칸을 정하는 폼 (초대 수락 · 비밀번호 재설정)의 칸 · 오류 상태.
 * 보내기 · 실패 처리는 화면마다 다르므로 각 화면이 한다
 */
export function useNewPasswordForm() {
  const formRef = useRef<HTMLFormElement>(null);
  const [values, setValues] = useState<NewPasswordValues>({
    password: '',
    passwordConfirm: '',
  });
  const [errors, setErrors] = useState<FieldErrors<NewPasswordField>>({});
  const [formError, setFormError] = useState<string | null>(null);

  // 다른 화면으로 옮겨도 이 화면은 숨은 채 DOM에 남으므로(cacheComponents · Activity) 보낸 뒤에는 옮기기 전에(clearPasswords),
  // 링크 · 뒤로 가기로 떠나면 숨을 때 비밀번호 두 칸을 비운다 (login-form과 같음)
  useLayoutEffect(() => () => setValues(withoutPasswords), []);

  const change =
    (field: NewPasswordField) => (event: ChangeEvent<HTMLInputElement>) => {
      const { value } = event.target;
      setValues((current) => ({ ...current, [field]: value }));
      // 두 칸 중 하나를 고치면 "똑같이 입력해주세요"도 다시 확인해야 하므로 함께 지운다. 지난 제출의 실패 알림도 맞지 않는다
      setErrors({});
      setFormError(null);
    };

  /** 두 칸을 검사한다. 오류가 있으면 보이고 첫 오류 칸으로 포커스를 옮긴 뒤 false */
  const validate = () => {
    const found = validateNewPassword(values);
    // 포커스를 옮기기 전에 입력에 aria-invalid · 오류 연결이 붙어 있어야 화면 읽기 프로그램이 오류까지 읽는다
    flushSync(() => {
      setErrors(found);
      setFormError(null);
    });
    const first = firstErrorField(NEW_PASSWORD_FIELDS, found);
    if (first) {
      focusField(formRef.current, first);
      return false;
    }
    return true;
  };

  /** 서버가 거절한 까닭을 칸 오류(칸으로 포커스) 또는 폼 알림으로 보인다 */
  const showFailure = (
    field: NewPasswordField | undefined,
    message: string,
  ) => {
    flushSync(() => {
      if (field) setErrors({ [field]: message });
      else setFormError(message);
    });
    if (field) focusField(formRef.current, field);
  };

  /** 보낸 뒤에는 입력한 비밀번호를 더 쓰지 않는다 */
  const clearPasswords = () => setValues(withoutPasswords);

  return {
    formRef,
    values,
    errors,
    formError,
    change,
    validate,
    showFailure,
    clearPasswords,
  };
}
