import { NETWORK_ERROR, isApiError } from '@/lib/api';
import { INVALID_EMAIL_MESSAGE } from '@/shared/utils/email';
import { PHONE_FORMAT_MESSAGE } from '@/shared/utils/phone';
import { invalidFields } from '@/shared/utils/api-validation';
import {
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
/** 로그인 화면은 이 알림 아래에 비밀번호 찾기 링크를 붙인다 (login-form) */
export const INVALID_CREDENTIALS_MESSAGE =
  '이메일과 비밀번호를 다시 확인해주세요.';
/**
 * 로그인 창이 받지 않는 계정으로 로그인했을 때 (session-store WrongLoginAudienceError).
 * 고객 로그인은 운영자 · 관리자 계정을, 관리자 로그인은 고객 계정을 받지 않는다.
 * 로그인 화면은 이 알림 아래에 맞는 로그인 창으로 가는 링크를 붙인다 (login-form)
 */
export const WRONG_AUDIENCE_MESSAGE = {
  customer: '운영자 계정이에요. 관리자 로그인에서 로그인해주세요.',
  backoffice: '운영자 계정이 아니에요. 고객 로그인에서 로그인해주세요.',
} as const;
/**
 * 요청 제한(429). 서버 오류와 같은 '잠시 후'만 보이면 고객이 바로 다시 눌러 계속 막히므로 얼마나 기다릴지 붙인다.
 * 로그인 실패 제한은 30초부터 두 배씩 최대 5분, 가입은 IP당 1시간 10회다 (docs/api.md 2장 호출 제한)
 */
export const LOGIN_RATE_LIMITED_MESSAGE =
  '잠시 후 다시 로그인해주세요. 최대 5분이 걸려요.';
export const SIGNUP_RATE_LIMITED_MESSAGE =
  '잠시 후 다시 가입해주세요. 최대 1시간이 걸려요.';

/** 로그인 실패를 고객 문구로 바꾼다 (docs/api.md 2장 POST /auth/login 에러) */
export function loginFailure(error: unknown): AuthFailure<LoginField> {
  if (isApiError(error, 'INVALID_CREDENTIALS')) {
    // 계정이 있는지 알려 주지 않도록 어느 칸이 틀렸는지 나누지 않는다 (서버도 같은 응답)
    return { message: INVALID_CREDENTIALS_MESSAGE, focus: 'password' };
  }
  if (isApiError(error, 'RATE_LIMITED')) {
    return { message: LOGIN_RATE_LIMITED_MESSAGE };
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
    return { message: SIGNUP_RATE_LIMITED_MESSAGE };
  }
  const fields = invalidFields(error);
  if (fields.includes('email')) {
    return { message: INVALID_EMAIL_MESSAGE, field: 'email' };
  }
  if (fields.includes('password')) {
    return { message: PASSWORD_LENGTH_MESSAGE, field: 'password' };
  }
  // 화면이 먼저 막으므로 서버 거절은 공백 · 길이 같은 다른 이유다 (2차 QA 24)
  if (fields.includes('name')) {
    return { message: '이름을 다시 확인해주세요.', field: 'name' };
  }
  if (fields.includes('phone')) {
    return { message: PHONE_FORMAT_MESSAGE, field: 'phone' };
  }
  if (isApiError(error, NETWORK_ERROR)) return { message: NETWORK_MESSAGE };
  // 약관 미동의(`agreements` · `agreements.*`)도 여기로 온다. 화면은 둘 다 체크해야 보내므로 고객이 고칠 일이 아니라
  // FE · BE가 어긋난 경우다(새 필수 약관 등). 약관 칸 오류로 보이면 다시 체크해도 같은 실패라 일반 실패로 둔다
  return { message: '잠시 후 다시 가입해주세요.' };
}

/**
 * 재설정은 요청 · 변경을 합쳐 IP당 1시간 10회라, 막히면 그 IP의 첫 호출부터 1시간이 지나야 풀린다 (docs/api.md 2장).
 * 유효한 링크로 바꿀 때도 날 수 있다
 */
export const RESET_RATE_LIMITED_MESSAGE =
  '잠시 후 다시 시도해주세요. 최대 1시간이 걸려요.';
/** 재설정 링크가 무효 · 만료 · 사용됨. 화면은 폼 대신 메일을 다시 받으라고 안내한다 */
export const RESET_LINK_INVALID = 'link-invalid';

/** 재설정 메일 요청 실패를 고객 문구로 바꾼다 (docs/api.md 2장 POST /auth/password-reset 에러) */
export function resetMailFailure(error: unknown): AuthFailure<'email'> {
  if (isApiError(error, 'RATE_LIMITED')) {
    return { message: RESET_RATE_LIMITED_MESSAGE };
  }
  // 탈퇴 계정용 주소처럼 서버만 아는 형식 오류도 이메일 칸에 보인다
  if (invalidFields(error).includes('email')) {
    return { message: INVALID_EMAIL_MESSAGE, field: 'email' };
  }
  return { message: NETWORK_MESSAGE };
}

/**
 * 새 비밀번호로 바꾸기 실패를 고객 문구로 바꾼다 (docs/api.md 2장 POST /auth/password-reset 에러).
 * 링크를 쓸 수 없으면(400 TOKEN_INVALID, 주소를 잘라 붙여 token 형식이 틀린 400 VALIDATION_FAILED) RESET_LINK_INVALID
 */
export function resetPasswordFailure(
  error: unknown,
): AuthFailure<'password'> | typeof RESET_LINK_INVALID {
  const fields = invalidFields(error);
  if (isApiError(error, 'TOKEN_INVALID') || fields.includes('token')) {
    return RESET_LINK_INVALID;
  }
  if (isApiError(error, 'RATE_LIMITED')) {
    return { message: RESET_RATE_LIMITED_MESSAGE };
  }
  if (fields.includes('password')) {
    return { message: PASSWORD_LENGTH_MESSAGE, field: 'password' };
  }
  return { message: NETWORK_MESSAGE };
}

/** 초대 수락도 IP당 1시간 10회라(docs/api.md 2장) 막히면 최대 1시간이 걸린다 */
export const ACCEPT_RATE_LIMITED_MESSAGE = RESET_RATE_LIMITED_MESSAGE;
/** 초대 링크가 무효 · 만료 · 사용됨 · 계정이 초대 대기가 아님. 화면은 폼 대신 안내한다 */
export const INVITE_LINK_INVALID = 'invite-link-invalid';

/**
 * 초대 수락 실패를 고객 문구로 바꾼다 (docs/api.md 2장 POST /auth/accept-invite 에러).
 * 링크를 쓸 수 없으면(400 TOKEN_INVALID, 주소를 잘라 붙여 token 형식이 틀린 400 VALIDATION_FAILED) INVITE_LINK_INVALID
 */
export function acceptInviteFailure(
  error: unknown,
): AuthFailure<'password'> | typeof INVITE_LINK_INVALID {
  const fields = invalidFields(error);
  if (isApiError(error, 'TOKEN_INVALID') || fields.includes('token')) {
    return INVITE_LINK_INVALID;
  }
  if (isApiError(error, 'RATE_LIMITED')) {
    return { message: ACCEPT_RATE_LIMITED_MESSAGE };
  }
  if (fields.includes('password')) {
    return { message: PASSWORD_LENGTH_MESSAGE, field: 'password' };
  }
  return { message: NETWORK_MESSAGE };
}
