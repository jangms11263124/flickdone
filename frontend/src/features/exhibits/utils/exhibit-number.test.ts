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
    // 앞말에 숫자 글자가 섞여도 "번" 바로 앞 덩어리를 읽는다 (MR !320 리뷰 P3)
    ['이거 십이번', 12],
    ['작품이 십이번', 12],
    ['오늘 칠번', 7],
    ['이번에 들을 건 칠번', 7],
    ['십이번 말고 칠번', 7],
    ['작품 번호 45번이요', 45],
    // "번"이 없으면 숫자 글자로만 된 낱말을 읽는다(마지막 것)
    ['이거 십이', 12],
    ['오늘 칠', 7],
    ['삼천 이백', 3200],
    ['번호는 45', 45],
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
    '이번에는',
    '사람이 많아요',
    // 띄어 쓰지 않은 앞말은 잘라 낼 수 없어 22로 잘못 읽지 않고 다시 말하게 한다
    '작품이십이번',
  ])('%s → null', (text) => {
    expect(parseSpokenNumber(text)).toBeNull();
  });
});
