import { describe, expect, it } from 'vitest';
import { parseSpokenNumber, parseTypedNumber } from './exhibit-number';

describe('parseTypedNumber', () => {
  it.each([
    ['12', 12],
    [' 7 ', 7],
    ['007', 7],
    ['9999', 9999],
    ['1', 1],
  ])('%s → %d', (text, expected) => {
    expect(parseTypedNumber(text)).toBe(expected);
  });

  it.each(['', '0', '10000', '1e3', '12.5', '-1', '12번', '000000000'])(
    '%s → null',
    (text) => {
      expect(parseTypedNumber(text)).toBeNull();
    },
  );
});

describe('parseSpokenNumber', () => {
  it.each([
    ['12번', 12],
    ['12 번', 12],
    ['작품 번호 45번이요', 45],
    ['십이 번', 12],
    ['십 번', 10],
    ['이십삼', 23],
    ['백 번', 100],
    ['백일', 101],
    ['삼천이백오십칠 번', 3257],
    ['구천구백구십구', 9999],
    ['일 이', 12],
    ['공칠', 7],
    ['육십', 60],
  ])('%s → %d', (text, expected) => {
    expect(parseSpokenNumber(text)).toBe(expected);
  });

  it.each([
    '',
    '안녕하세요',
    '영',
    '0번',
    '만 번',
    '10000번',
    '십백',
    '이삼십',
    '123456789번',
  ])('%s → null', (text) => {
    expect(parseSpokenNumber(text)).toBeNull();
  });
});
