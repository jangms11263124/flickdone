import { describe, expect, it } from 'vitest';
import { EMAIL_MAX, isEmailFormat } from './email';

describe('isEmailFormat', () => {
  it.each(['a@b.c', 'user.name@example.co.kr', 'a@b..c', 'a@b.c.'])(
    '%s는 이메일 모양이다',
    (value) => {
      expect(isEmailFormat(value)).toBe(true);
    },
  );

  it.each([
    '',
    'a',
    '@b.c',
    'a@',
    'a@bc',
    'a@.c',
    'a@b.',
    'a@@b.c',
    'a@b.c@d',
    'a b@c.d',
    'a@b c.d',
  ])('%j는 이메일 모양이 아니다', (value) => {
    expect(isEmailFormat(value)).toBe(false);
  });

  it('길이 한도까지는 모양을 보고, 넘으면 거절한다', () => {
    const domain = '@b.co';
    const fits = 'x'.repeat(EMAIL_MAX - domain.length) + domain;

    expect(isEmailFormat(fits)).toBe(true);
    expect(isEmailFormat(`x${fits}`)).toBe(false);
  });
});
