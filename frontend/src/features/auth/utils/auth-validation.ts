import type { ApiRequestBody } from '@/shared/types/api';

/** 가입 요청 검증과 같은 한도 (docs/api.md 2장 POST /auth/signup) */
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;
const EMAIL_MAX = 255;
const COMPANY_NAME_MAX = 100;

// 형식만 대략 본다. 더 엄격한 서버 검증에 걸리면 400 VALIDATION_FAILED를 이메일 칸 오류로 보여 준다
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type FieldErrors<F extends string> = Partial<Record<F, string>>;

export type LoginValues = { email: string; password: string };
export type LoginField = keyof LoginValues;
/** 화면 위에서 아래 순서. 제출할 때 이 순서로 첫 오류 칸에 포커스한다 */
export const LOGIN_FIELDS: readonly LoginField[] = ['email', 'password'];

export type SignupValues = {
  email: string;
  password: string;
  passwordConfirm: string;
  companyName: string;
  agreeTerms: boolean;
  agreePrivacy: boolean;
};
/** agreements: 필수 약관 동의 묶음 */
export type SignupField =
  'email' | 'password' | 'passwordConfirm' | 'companyName' | 'agreements';
export const SIGNUP_FIELDS: readonly SignupField[] = [
  'email',
  'password',
  'passwordConfirm',
  'companyName',
  'agreements',
];

export const EMPTY_SIGNUP: SignupValues = {
  email: '',
  password: '',
  passwordConfirm: '',
  companyName: '',
  agreeTerms: false,
  agreePrivacy: false,
};

export const INVALID_EMAIL_MESSAGE =
  '이메일 형식을 확인해 주세요. 예: name@company.com';
export const PASSWORD_LENGTH_MESSAGE = `비밀번호는 ${PASSWORD_MIN} ~ ${PASSWORD_MAX}자로 입력해 주세요.`;
export const COMPANY_NAME_LENGTH_MESSAGE = `회사명은 ${COMPANY_NAME_MAX}자까지 입력할 수 있어요.`;

/**
 * 로그인 입력 검증. 비밀번호 길이 규칙은 가입에서만 안내하고(docs/screens.md 5장 13번), 여기서는 비었는지와 서버 한도만 본다
 */
export function validateLogin({
  email,
  password,
}: LoginValues): FieldErrors<LoginField> {
  const errors: FieldErrors<LoginField> = {};
  const emailProblem = emailError(email);
  if (emailProblem) errors.email = emailProblem;
  if (!password) errors.password = '비밀번호를 입력해 주세요.';
  else if (password.length > PASSWORD_MAX) {
    errors.password = `비밀번호는 ${PASSWORD_MAX}자까지 입력할 수 있어요.`;
  }
  return errors;
}

/** 가입 입력 검증: 이메일 형식, 비밀번호 8 ~ 128자, 비밀번호 확인 일치, 회사명 길이, 필수 약관 동의 */
export function validateSignup(values: SignupValues): FieldErrors<SignupField> {
  const errors: FieldErrors<SignupField> = {};
  const emailProblem = emailError(values.email);
  if (emailProblem) errors.email = emailProblem;

  const { password, passwordConfirm } = values;
  if (!password) errors.password = '비밀번호를 입력해 주세요.';
  else if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
    errors.password = PASSWORD_LENGTH_MESSAGE;
  }
  if (!passwordConfirm) {
    errors.passwordConfirm = '비밀번호를 한 번 더 입력해 주세요.';
  } else if (passwordConfirm !== password) {
    errors.passwordConfirm = '비밀번호가 서로 달라요. 다시 확인해 주세요.';
  }

  if (values.companyName.trim().length > COMPANY_NAME_MAX) {
    errors.companyName = COMPANY_NAME_LENGTH_MESSAGE;
  }
  if (!values.agreeTerms || !values.agreePrivacy) {
    errors.agreements = '필수 약관에 모두 동의해 주세요.';
  }
  return errors;
}

/** 비밀번호 확인 칸 아래 "비밀번호가 같아요"를 보일지 */
export function passwordsMatch({
  password,
  passwordConfirm,
}: Pick<SignupValues, 'password' | 'passwordConfirm'>): boolean {
  return passwordConfirm.length > 0 && passwordConfirm === password;
}

/** 오류가 있는 첫 칸 (화면 순서) */
export function firstErrorField<F extends string>(
  order: readonly F[],
  errors: FieldErrors<F>,
): F | undefined {
  return order.find((field) => errors[field]);
}

/** 가입 요청 본문. 약관 동의는 받을 칸이 없어 보내지 않는다(BE와 저장 여부 확인 중). 회사명은 비었으면 뺀다 */
export function toSignupBody(
  values: SignupValues,
): ApiRequestBody<'/auth/signup', 'post'> {
  const companyName = values.companyName.trim();
  return {
    email: values.email.trim(),
    password: values.password,
    ...(companyName && { companyName }),
  };
}

function emailError(email: string): string | undefined {
  const value = email.trim();
  if (!value) return '이메일을 입력해 주세요.';
  if (value.length > EMAIL_MAX || !EMAIL_PATTERN.test(value)) {
    return INVALID_EMAIL_MESSAGE;
  }
  return undefined;
}
