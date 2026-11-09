import { INVALID_EMAIL_MESSAGE } from '@/shared/utils/email';
import { describe, expect, it } from 'vitest';
import {
  AGREEMENTS_MESSAGE,
  EMPTY_SIGNUP,
  LOGIN_FIELDS,
  PASSWORD_LENGTH_MESSAGE,
  PASSWORD_TOO_LONG_MESSAGE,
  SIGNUP_FIELDS,
  agreedToAll,
  firstErrorField,
  passwordLongEnough,
  passwordsMatch,
  toSignupBody,
  validateLogin,
  validateNewPassword,
  validateResetEmail,
  validateSignup,
  type AgreedSignupValues,
} from './auth-validation';

const VALID_SIGNUP: AgreedSignupValues = {
  email: ' Kim@Example.com ',
  password: 'a'.repeat(8),
  passwordConfirm: 'a'.repeat(8),
  agreeTerms: true,
  agreePrivacy: true,
};

describe('validateLogin', () => {
  it('비었으면 칸마다 입력 안내', () => {
    expect(validateLogin({ email: '  ', password: '' })).toEqual({
      email: '이메일을 입력해주세요.',
      password: '비밀번호를 입력해주세요.',
    });
  });

  it.each([
    'kim',
    'kim@example',
    'kim @example.com',
    `${'a'.repeat(250)}@example.com`,
  ])('이메일 형식이 아니면(%j) 형식 안내', (email) => {
    expect(validateLogin({ email, password: 'x' }).email).toBe(
      INVALID_EMAIL_MESSAGE,
    );
  });

  it('로그인은 비밀번호 최소 길이를 보지 않고 서버 한도(128자)만 본다', () => {
    expect(validateLogin({ email: 'kim@example.com', password: 'x' })).toEqual(
      {},
    );
    expect(
      validateLogin({ email: 'kim@example.com', password: 'a'.repeat(129) })
        .password,
    ).toBe('비밀번호는 128자까지 쓸 수 있어요.');
  });
});

describe('validateSignup', () => {
  it('규칙에 맞으면 오류 없음 (이메일 앞뒤 공백은 허용)', () => {
    expect(validateSignup(VALID_SIGNUP)).toEqual({});
  });

  it('비밀번호는 8 ~ 128자. 짧을 때와 길 때 안내가 다르다', () => {
    const withPassword = (password: string) =>
      validateSignup({ ...VALID_SIGNUP, password, passwordConfirm: password })
        .password;
    expect(withPassword('a'.repeat(7))).toBe(PASSWORD_LENGTH_MESSAGE);
    expect(withPassword('a'.repeat(8))).toBeUndefined();
    expect(withPassword('a'.repeat(128))).toBeUndefined();
    expect(withPassword('a'.repeat(129))).toBe(PASSWORD_TOO_LONG_MESSAGE);
  });

  it('비밀번호 확인이 비었거나 다르면 안내', () => {
    expect(
      validateSignup({ ...VALID_SIGNUP, passwordConfirm: '' }).passwordConfirm,
    ).toBe('비밀번호를 한 번 더 입력해주세요.');
    expect(
      validateSignup({ ...VALID_SIGNUP, passwordConfirm: 'b'.repeat(8) })
        .passwordConfirm,
    ).toBe('위 비밀번호와 똑같이 입력해주세요.');
  });

  it('필수 약관 둘 다 동의해야 한다', () => {
    expect(
      validateSignup({ ...VALID_SIGNUP, agreePrivacy: false }).agreements,
    ).toBe(AGREEMENTS_MESSAGE);
    expect(
      validateSignup({ ...VALID_SIGNUP, agreeTerms: false }).agreements,
    ).toBe('필수 약관에 모두 동의해주세요.');
  });

  it('빈 폼은 모든 필수 칸이 오류이고, 첫 오류는 이메일', () => {
    const errors = validateSignup(EMPTY_SIGNUP);
    expect(Object.keys(errors).sort()).toEqual(
      ['agreements', 'email', 'password', 'passwordConfirm'].sort(),
    );
    expect(firstErrorField(SIGNUP_FIELDS, errors)).toBe('email');
  });
});

describe('firstErrorField', () => {
  it('화면 순서로 첫 오류 칸, 없으면 undefined', () => {
    expect(firstErrorField(LOGIN_FIELDS, { password: 'x' })).toBe('password');
    expect(firstErrorField(LOGIN_FIELDS, {})).toBeUndefined();
  });
});

describe('passwordsMatch', () => {
  it('확인 칸을 입력했고 같을 때만', () => {
    expect(passwordsMatch({ password: '', passwordConfirm: '' })).toBe(false);
    expect(passwordsMatch({ password: 'abc', passwordConfirm: 'ab' })).toBe(
      false,
    );
    expect(passwordsMatch({ password: 'abc', passwordConfirm: 'abc' })).toBe(
      true,
    );
  });
});

describe('passwordLongEnough', () => {
  it('가입 검증과 같은 8 ~ 128자일 때만', () => {
    expect(passwordLongEnough('a'.repeat(7))).toBe(false);
    expect(passwordLongEnough('a'.repeat(8))).toBe(true);
    expect(passwordLongEnough('a'.repeat(128))).toBe(true);
    expect(passwordLongEnough('a'.repeat(129))).toBe(false);
  });
});

describe('agreedToAll', () => {
  it('필수 약관 둘 다 체크했을 때만', () => {
    expect(agreedToAll(VALID_SIGNUP)).toBe(true);
    expect(agreedToAll({ ...VALID_SIGNUP, agreeTerms: false })).toBe(false);
    expect(agreedToAll({ ...VALID_SIGNUP, agreePrivacy: false })).toBe(false);
  });
});

describe('toSignupBody', () => {
  it('이메일 앞뒤 공백을 빼고, 필수 약관 동의를 함께 보낸다 (S15P31D110-206)', () => {
    expect(toSignupBody(VALID_SIGNUP)).toEqual({
      email: 'Kim@Example.com',
      password: 'a'.repeat(8),
      agreements: { termsOfService: true, privacyPolicy: true },
    });
  });

  it('비밀번호는 앞뒤 공백도 그대로 보낸다. 이름 · 회사명 · 연락처는 보내지 않는다 (정의서 F3-01)', () => {
    expect(toSignupBody({ ...VALID_SIGNUP, password: ' pass word ' })).toEqual({
      email: 'Kim@Example.com',
      password: ' pass word ',
      agreements: { termsOfService: true, privacyPolicy: true },
    });
  });
});

describe('validateNewPassword', () => {
  it('비었으면 두 칸 모두 입력 안내', () => {
    expect(validateNewPassword({ password: '', passwordConfirm: '' })).toEqual({
      password: '비밀번호를 입력해주세요.',
      passwordConfirm: '비밀번호를 한 번 더 입력해주세요.',
    });
  });

  it('서버와 같은 8 ~ 128자, 확인 칸이 다르면 같게 입력 안내', () => {
    expect(
      validateNewPassword({
        password: 'a'.repeat(7),
        passwordConfirm: 'a'.repeat(7),
      }),
    ).toEqual({ password: PASSWORD_LENGTH_MESSAGE });
    expect(
      validateNewPassword({
        password: 'a'.repeat(129),
        passwordConfirm: 'a'.repeat(129),
      }),
    ).toEqual({ password: PASSWORD_TOO_LONG_MESSAGE });
    expect(
      validateNewPassword({ password: 'a'.repeat(8), passwordConfirm: 'b' }),
    ).toEqual({ passwordConfirm: '위 비밀번호와 똑같이 입력해주세요.' });
    expect(
      validateNewPassword({
        password: 'a'.repeat(128),
        passwordConfirm: 'a'.repeat(128),
      }),
    ).toEqual({});
  });
});

describe('validateResetEmail', () => {
  it('로그인 · 가입과 같은 이메일 규칙', () => {
    expect(validateResetEmail(' ')).toEqual({
      email: '이메일을 입력해주세요.',
    });
    expect(validateResetEmail('kim@example')).toEqual({
      email: INVALID_EMAIL_MESSAGE,
    });
    expect(validateResetEmail(' kim@example.com ')).toEqual({});
  });
});
