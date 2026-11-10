import { describe, expect, it } from 'vitest';
import { isPhoneFormat } from './phone';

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
