import type { ApiRequestBody } from '@/shared/types/api';
import {
  EMAIL_MAX,
  INVALID_EMAIL_MESSAGE,
  isEmailFormat,
} from '@/shared/utils/email';
import { PHONE_FORMAT_MESSAGE, isPhoneFormat } from '@/shared/utils/phone';

/** 가입 요청 검증과 같은 한도 (docs/api.md 2장 POST /auth/signup) */
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;
/** 이름 한도. 서버 가입 · 내 정보 검증과 같다 (앞뒤 공백을 뺀 길이) */
export const NAME_MAX = 100;

export type FieldErrors<F extends string> = Partial<Record<F, string>>;

export type LoginValues = { email: string; password: string };
export type LoginField = keyof LoginValues;
/** 화면 위에서 아래 순서. 제출할 때 이 순서로 첫 오류 칸에 포커스한다 */
export const LOGIN_FIELDS: readonly LoginField[] = ['email', 'password'];

export type SignupValues = {
  email: string;
  password: string;
  passwordConfirm: string;
  /** 이름 · 연락처는 필수 (2차 QA 24). 주문 받는 분 · 연락처에 미리 채운다 */
  name: string;
  phone: string;
  agreeTerms: boolean;
  agreePrivacy: boolean;
};
/** 필수 약관에 모두 동의한 가입 입력. 가입 요청은 둘 다 true여야 보낼 수 있다 (docs/api.md 2장 POST /auth/signup) */
export type AgreedSignupValues = SignupValues & {
  agreeTerms: true;
  agreePrivacy: true;
};
/** agreements: 필수 약관 동의 묶음 */
export type SignupField =
  'email' | 'password' | 'passwordConfirm' | 'name' | 'phone' | 'agreements';
export const SIGNUP_FIELDS: readonly SignupField[] = [
  'email',
  'password',
  'passwordConfirm',
  'name',
  'phone',
  'agreements',
];

export const EMPTY_SIGNUP: SignupValues = {
  email: '',
  password: '',
  passwordConfirm: '',
  name: '',
  phone: '',
  agreeTerms: false,
  agreePrivacy: false,
};

/** 새 비밀번호 두 칸 (가입 · 비밀번호 재설정) */
export type NewPasswordValues = Pick<
  SignupValues,
  'password' | 'passwordConfirm'
>;
export type NewPasswordField = keyof NewPasswordValues;
export const NEW_PASSWORD_FIELDS: readonly NewPasswordField[] = [
  'password',
  'passwordConfirm',
];

// 문구는 토스 UX 라이팅을 따른다: 할 일을 먼저, 긍정형 · 능동형, 예시처럼 칸에 이미 보이는 말은 되풀이하지 않는다
export const PASSWORD_LENGTH_MESSAGE = `비밀번호를 ${PASSWORD_MIN}자 이상 입력해주세요.`;
export const PASSWORD_TOO_LONG_MESSAGE = `비밀번호는 ${PASSWORD_MAX}자까지 쓸 수 있어요.`;
/** 필수 약관을 다 체크하지 않고 제출하면 약관 동의 칸 아래에 보인다 */
export const AGREEMENTS_MESSAGE = '필수 약관에 모두 동의해주세요.';
export const NAME_EMPTY_MESSAGE = '이름을 입력해주세요.';
export const NAME_TOO_LONG_MESSAGE = `이름은 ${NAME_MAX}자까지 쓸 수 있어요.`;
export const PHONE_EMPTY_MESSAGE = '연락처를 입력해주세요.';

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
  const passwordProblem = currentPasswordError(password);
  if (passwordProblem) errors.password = passwordProblem;
  return errors;
}

/**
 * 지금 비밀번호 칸 검증(로그인 · 탈퇴 재확인). 길이 규칙(8자 이상)은 가입에서만 안내하고 비었는지와 서버 한도만 본다
 */
export function currentPasswordError(password: string): string | undefined {
  if (!password) return '비밀번호를 입력해주세요.';
  if (password.length > PASSWORD_MAX) return PASSWORD_TOO_LONG_MESSAGE;
  return undefined;
}

/** 가입 입력 검증: 이메일 형식, 비밀번호 8 ~ 128자, 비밀번호 확인 일치, 이름 · 연락처(필수), 필수 약관 동의 */
export function validateSignup(values: SignupValues): FieldErrors<SignupField> {
  const errors: FieldErrors<SignupField> = validateNewPassword(values);
  const emailProblem = emailError(values.email);
  if (emailProblem) errors.email = emailProblem;
  const nameProblem = nameError(values.name);
  if (nameProblem) errors.name = nameProblem;
  const phoneProblem = phoneError(values.phone);
  if (phoneProblem) errors.phone = phoneProblem;

  if (!agreedToAll(values)) errors.agreements = AGREEMENTS_MESSAGE;
  return errors;
}

/** 필수 약관 둘 다 체크했는지 */
export function agreedToAll(
  values: SignupValues,
): values is AgreedSignupValues {
  return values.agreeTerms && values.agreePrivacy;
}

/** 새 비밀번호 검증 (가입 · 비밀번호 재설정): 8 ~ 128자, 확인 칸 일치. 서버 한도와 같다 */
export function validateNewPassword({
  password,
  passwordConfirm,
}: NewPasswordValues): FieldErrors<NewPasswordField> {
  const errors: FieldErrors<NewPasswordField> = {};
  if (!password) errors.password = '비밀번호를 입력해주세요.';
  else if (password.length < PASSWORD_MIN) {
    errors.password = PASSWORD_LENGTH_MESSAGE;
  } else if (password.length > PASSWORD_MAX) {
    errors.password = PASSWORD_TOO_LONG_MESSAGE;
  }
  if (!passwordConfirm) {
    errors.passwordConfirm = '비밀번호를 한 번 더 입력해주세요.';
  } else if (passwordConfirm !== password) {
    errors.passwordConfirm = '위 비밀번호와 똑같이 입력해주세요.';
  }
  return errors;
}

/** 비밀번호 재설정 메일 요청 검증: 이메일 형식만 (로그인 · 가입과 같은 규칙) */
export function validateResetEmail(email: string): FieldErrors<'email'> {
  const problem = emailError(email);
  return problem ? { email: problem } : {};
}

/** 비밀번호 칸 아래 "8자 이상"을 충족으로 보일지 (가입 검증과 같은 길이 규칙) */
export function passwordLongEnough(password: string): boolean {
  return password.length >= PASSWORD_MIN && password.length <= PASSWORD_MAX;
}

/** 비밀번호 확인 칸 아래 "비밀번호가 같아요"를 보일지 */
export function passwordsMatch({
  password,
  passwordConfirm,
}: NewPasswordValues): boolean {
  return passwordConfirm.length > 0 && passwordConfirm === password;
}

/**
 * 비밀번호 확인 칸 아래 "비밀번호가 달라요"를 보일지 (4차 QA 14번).
 * 아직 입력하는 중(위 비밀번호의 앞부분과 같음)이면 알리지 않고, 갈라졌거나 길이를 다 채웠는데 다르면 바로 알린다
 */
export function passwordsDiffer({
  password,
  passwordConfirm,
}: NewPasswordValues): boolean {
  if (!passwordConfirm || passwordConfirm === password) return false;
  return (
    !password.startsWith(passwordConfirm) ||
    passwordConfirm.length >= password.length
  );
}

/** 오류가 있는 첫 칸 (화면 순서) */
export function firstErrorField<F extends string>(
  order: readonly F[],
  errors: FieldErrors<F>,
): F | undefined {
  return order.find((field) => errors[field]);
}

/**
 * 가입 요청 본문. 체크한 필수 약관 동의를 그대로 보내면 서버가 종류별로 동의 시각과 약관 버전을 남긴다(버전은 서버가 정한다).
 * 이름 · 연락처는 필수로 받는다(2차 QA 24). 회사명은 정의서 F3-01에 없어 받지 않는다 (docs/screens.md 5장 16번)
 */
export function toSignupBody(
  values: AgreedSignupValues,
): ApiRequestBody<'/auth/signup', 'post'> {
  return {
    email: values.email.trim(),
    password: values.password,
    name: values.name.trim(),
    phone: values.phone.trim(),
    agreements: {
      termsOfService: values.agreeTerms,
      privacyPolicy: values.agreePrivacy,
    },
  };
}

/** 이름 칸 검증 (가입 · 내 정보). 비울 수 없다 (2차 QA 24) */
export function nameError(name: string): string | undefined {
  const value = name.trim();
  if (!value) return NAME_EMPTY_MESSAGE;
  if (value.length > NAME_MAX) return NAME_TOO_LONG_MESSAGE;
  return undefined;
}

/** 연락처 칸 검증 (가입 · 내 정보). 비울 수 없고 05-3 받는 분 연락처와 같은 형식이어야 한다 (2차 QA 24) */
export function phoneError(phone: string): string | undefined {
  const value = phone.trim();
  if (!value) return PHONE_EMPTY_MESSAGE;
  if (!isPhoneFormat(value)) return PHONE_FORMAT_MESSAGE;
  return undefined;
}

function emailError(email: string): string | undefined {
  const value = email.trim();
  if (!value) return '이메일을 입력해주세요.';
  if (value.length > EMAIL_MAX || !isEmailFormat(value)) {
    return INVALID_EMAIL_MESSAGE;
  }
  return undefined;
}
