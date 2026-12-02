import { describe, expect, it } from 'vitest';
import {
  formatPhoneInput,
  isPhoneFormat,
  phoneDigits,
  phoneDisplay,
} from './phone';

describe('isPhoneFormat', () => {
  it.each([
    '010-1234-5678',
    '01012345678',
    '011-123-4567',
    '02-123-4567',
    '031-1234-5678',
    '070-1234-5678',
  ])('%s는 연락처로 받는다', (value) => {
    expect(isPhoneFormat(value)).toBe(true);
  });

  it.each(['', '010-12-5678', '012-1234-5678', '1588-1234', '010 1234 5678'])(
    '"%s"는 받지 않는다',
    (value) => {
      expect(isPhoneFormat(value)).toBe(false);
    },
  );
});

describe('formatPhoneInput', () => {
  it.each([
    ['010', '010'],
    ['0101', '010-1'],
    ['0101234', '010-123-4'],
    ['01012345', '010-123-45'],
    ['01012345678', '010-1234-5678'],
    ['010-1234-5678', '010-1234-5678'],
    ['0111234567', '011-123-4567'],
    ['021234567', '02-123-4567'],
    ['0212345678', '02-1234-5678'],
    ['010123456789', '010-1234-5678'],
    ['010 1234 5678', '010-1234-5678'],
    ['', ''],
  ])('"%s"는 "%s"로 쓴다', (value, expected) => {
    expect(formatPhoneInput(value)).toBe(expected);
  });

  it('다 쓴 번호는 연락처 검사를 통과한다', () => {
    for (const value of ['01012345678', '021234567', '0311234567']) {
      expect(isPhoneFormat(formatPhoneInput(value))).toBe(true);
    }
  });
});

describe('phoneDisplay (5차 QA 1번)', () => {
  it.each([
    ['01012345678', '010-1234-5678'],
    ['010-1234-5678', '010-1234-5678'],
    ['0212345678', '02-1234-5678'],
    ['0311234567', '031-123-4567'],
    [' 07012345678 ', '070-1234-5678'],
    ['12345', '12345'],
    ['', ''],
  ])('"%s"는 "%s"로 보인다', (value, expected) => {
    expect(phoneDisplay(value)).toBe(expected);
  });

  it('phoneDigits는 하이픈 · 공백을 뺀 숫자만 남긴다', () => {
    expect(phoneDigits(' 010-1234 5678 ')).toBe('01012345678');
  });
});
