import { NETWORK_ERROR, isApiError } from '@/lib/api';
import {
  INVALID_EMAIL_MESSAGE,
  PASSWORD_LENGTH_MESSAGE,
  type LoginField,
  type SignupField,
} from './auth-validation';

/**
 * 서버 실패를 어디에 어떤 문구로 보일지.
 * field가 있으면 그 칸 아래 오류로, 없으면 제출 버튼 위 알림으로 보이고 focus 칸으로 포커스를 옮긴다
 */
export type AuthFailure<F extends string> = {
  message: string;
  field?: F;
  focus?: F;
};

// 문구는 토스 UX 라이팅을 따른다: 할 일을 짧게 말하고 이유는 꼭 필요할 때만 붙인다
export const NETWORK_MESSAGE = '잠시 후 다시 시도해주세요.';
export const LOGIN_FAILED_MESSAGE = '잠시 후 다시 로그인해주세요.';
/** 가입은 됐는데 바로 뒤 로그인 상태를 불러오지 못함. 다시 가입하면 이미 가입한 이메일이 되므로 로그인으로 안내한다 */
export const SIGNED_UP_MESSAGE = '가입을 마쳤어요. 로그인해주세요.';
/** 가입 화면은 이 문구 옆에 로그인 링크를 붙인다 (signup-form) */
export const EMAIL_TAKEN_MESSAGE = '이미 가입한 이메일이에요.';

/** 로그인 실패를 고객 문구로 바꾼다 (docs/api.md 2장 POST /auth/login 에러) */
export function loginFailure(error: unknown): AuthFailure<LoginField> {
  if (isApiError(error, 'INVALID_CREDENTIALS')) {
    // 계정이 있는지 알려 주지 않도록 어느 칸이 틀렸는지 나누지 않는다 (서버도 같은 응답)
    return {
      message: '이메일과 비밀번호를 다시 확인해주세요.',
      focus: 'password',
    };
  }
  if (isApiError(error, 'RATE_LIMITED')) {
    return {
      message: '잠시 후 다시 로그인해주세요.',
    };
  }
  if (invalidFields(error).includes('email')) {
    return { message: INVALID_EMAIL_MESSAGE, field: 'email' };
  }
  if (isApiError(error, NETWORK_ERROR)) return { message: NETWORK_MESSAGE };
  return { message: LOGIN_FAILED_MESSAGE };
}

/** 가입 실패를 고객 문구로 바꾼다 (docs/api.md 2장 POST /auth/signup 에러) */
export function signupFailure(error: unknown): AuthFailure<SignupField> {
  if (isApiError(error, 'EMAIL_ALREADY_EXISTS')) {
    return { message: EMAIL_TAKEN_MESSAGE, field: 'email' };
  }
  if (isApiError(error, 'RATE_LIMITED')) {
    return {
      message: '잠시 후 다시 가입해주세요.',
    };
  }
  const fields = invalidFields(error);
  if (fields.includes('email')) {
    return { message: INVALID_EMAIL_MESSAGE, field: 'email' };
  }
  if (fields.includes('password')) {
    return { message: PASSWORD_LENGTH_MESSAGE, field: 'password' };
  }
  if (isApiError(error, NETWORK_ERROR)) return { message: NETWORK_MESSAGE };
  return { message: '잠시 후 다시 가입해주세요.' };
}

/** 400 VALIDATION_FAILED의 `details.fields[].path` (backend common/validation.ts) */
export function invalidFields(error: unknown): string[] {
  if (!isApiError(error, 'VALIDATION_FAILED')) return [];
  const { fields } = error.details;
  if (!Array.isArray(fields)) return [];
  return fields.flatMap((field: unknown) =>
    typeof field === 'object' &&
    field !== null &&
    'path' in field &&
    typeof field.path === 'string'
      ? [field.path]
      : [],
  );
}
