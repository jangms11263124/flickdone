import { describe, expect, it } from 'vitest';
import {
  EMPTY_SIGNUP,
  INVALID_EMAIL_MESSAGE,
  LOGIN_FIELDS,
  PASSWORD_LENGTH_MESSAGE,
  SIGNUP_FIELDS,
  firstErrorField,
  passwordsMatch,
  toSignupBody,
  validateLogin,
  validateSignup,
  type SignupValues,
} from './auth-validation';

const VALID_SIGNUP: SignupValues = {
  email: ' Kim@Example.com ',
  password: 'a'.repeat(8),
  passwordConfirm: 'a'.repeat(8),
  companyName: '',
  agreeTerms: true,
  agreePrivacy: true,
};

describe('validateLogin', () => {
  it('비었으면 칸마다 입력 안내', () => {
    expect(validateLogin({ email: '  ', password: '' })).toEqual({
      email: '이메일을 입력해 주세요.',
      password: '비밀번호를 입력해 주세요.',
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
    ).toBe('비밀번호는 128자까지 입력할 수 있어요.');
  });
});

describe('validateSignup', () => {
  it('규칙에 맞으면 오류 없음 (이메일 앞뒤 공백은 허용)', () => {
    expect(validateSignup(VALID_SIGNUP)).toEqual({});
  });

  it('비밀번호는 8 ~ 128자', () => {
    const withPassword = (password: string) =>
      validateSignup({ ...VALID_SIGNUP, password, passwordConfirm: password })
        .password;
    expect(withPassword('a'.repeat(7))).toBe(PASSWORD_LENGTH_MESSAGE);
    expect(withPassword('a'.repeat(8))).toBeUndefined();
    expect(withPassword('a'.repeat(128))).toBeUndefined();
    expect(withPassword('a'.repeat(129))).toBe(PASSWORD_LENGTH_MESSAGE);
  });

  it('비밀번호 확인이 비었거나 다르면 안내', () => {
    expect(
      validateSignup({ ...VALID_SIGNUP, passwordConfirm: '' }).passwordConfirm,
    ).toBe('비밀번호를 한 번 더 입력해 주세요.');
    expect(
      validateSignup({ ...VALID_SIGNUP, passwordConfirm: 'b'.repeat(8) })
        .passwordConfirm,
    ).toBe('비밀번호가 서로 달라요. 다시 확인해 주세요.');
  });

  it('회사명은 앞뒤 공백을 빼고 100자까지', () => {
    const company = (companyName: string) =>
      validateSignup({ ...VALID_SIGNUP, companyName }).companyName;
    expect(company(` ${'가'.repeat(100)} `)).toBeUndefined();
    expect(company('가'.repeat(101))).toBe(
      '회사명은 100자까지 입력할 수 있어요.',
    );
  });

  it('필수 약관 둘 다 동의해야 한다', () => {
    expect(
      validateSignup({ ...VALID_SIGNUP, agreePrivacy: false }).agreements,
    ).toBe('필수 약관에 모두 동의해 주세요.');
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

describe('toSignupBody', () => {
  it('이메일 앞뒤 공백을 빼고, 약관 동의는 보내지 않는다', () => {
    expect(toSignupBody(VALID_SIGNUP)).toEqual({
      email: 'Kim@Example.com',
      password: 'a'.repeat(8),
    });
  });

  it('회사명은 앞뒤 공백을 빼고 보낸다. 비밀번호는 그대로', () => {
    expect(
      toSignupBody({
        ...VALID_SIGNUP,
        password: ' pass word ',
        companyName: ' 오리누 ',
      }),
    ).toEqual({
      email: 'Kim@Example.com',
      password: ' pass word ',
      companyName: '오리누',
    });
  });
});
