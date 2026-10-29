import { NETWORK_ERROR, isApiError } from '@/lib/api';
import {
  COMPANY_NAME_LENGTH_MESSAGE,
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

export const NETWORK_MESSAGE =
  '서버에 연결할 수 없어요. 연결을 확인하고 다시 시도해 주세요.';
export const LOGIN_FAILED_MESSAGE =
  '로그인하지 못했어요. 잠시 후 다시 시도해 주세요.';
/** 가입은 됐는데 바로 뒤 로그인 상태를 불러오지 못함. 다시 가입하면 이미 가입된 이메일이 되므로 로그인으로 안내한다 */
export const SIGNED_UP_MESSAGE =
  '가입은 끝났어요. 로그인 상태를 불러오지 못했으니 로그인 탭에서 다시 로그인해 주세요.';

/** 로그인 실패를 고객 문구로 바꾼다 (docs/api.md 2장 POST /auth/login 에러) */
export function loginFailure(error: unknown): AuthFailure<LoginField> {
  if (isApiError(error, 'INVALID_CREDENTIALS')) {
    // 계정이 있는지 알려 주지 않도록 어느 칸이 틀렸는지 나누지 않는다 (서버도 같은 응답)
    return {
      message: '이메일 또는 비밀번호가 맞지 않아요. 다시 확인해 주세요.',
      focus: 'password',
    };
  }
  if (isApiError(error, 'RATE_LIMITED')) {
    return {
      message: '로그인 시도가 많아 잠시 멈췄어요. 잠시 후 다시 시도해 주세요.',
    };
  }
  if (invalidFields(error).includes('email')) {
    return { message: INVALID_EMAIL_MESSAGE, field: 'email' };
  }
  if (isApiError(error, NETWORK_ERROR)) return { message: NETWORK_MESSAGE };
  return { message: LOGIN_FAILED_MESSAGE };
}

/** 가입 실패를 고객 문구로 바꾼다 (docs/api.md 2장 POST /auth/signup 에러) */
export function signupFailure(
  error: unknown,
): AuthFailure<SignupField> & { emailTaken?: boolean } {
  if (isApiError(error, 'EMAIL_ALREADY_EXISTS')) {
    // 화면에서 문구 뒤에 로그인 링크를 붙인다
    return {
      message: '이미 가입된 이메일이에요.',
      field: 'email',
      emailTaken: true,
    };
  }
  if (isApiError(error, 'RATE_LIMITED')) {
    return {
      message: '가입 요청이 많아 잠시 멈췄어요. 잠시 후 다시 시도해 주세요.',
    };
  }
  const fields = invalidFields(error);
  if (fields.includes('email')) {
    return { message: INVALID_EMAIL_MESSAGE, field: 'email' };
  }
  if (fields.includes('password')) {
    return { message: PASSWORD_LENGTH_MESSAGE, field: 'password' };
  }
  if (fields.includes('companyName')) {
    return { message: COMPANY_NAME_LENGTH_MESSAGE, field: 'companyName' };
  }
  if (isApiError(error, NETWORK_ERROR)) return { message: NETWORK_MESSAGE };
  return { message: '가입하지 못했어요. 잠시 후 다시 시도해 주세요.' };
}

/** 400 VALIDATION_FAILED의 `details.fields[].path` (backend common/validation.ts) */
function invalidFields(error: unknown): string[] {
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
