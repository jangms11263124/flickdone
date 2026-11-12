import { describe, expect, it } from 'vitest';
import { joinTexts, sentTexts } from './sent-texts';

describe('sentTexts', () => {
  it('보낸 차례대로 나눈 글이 합친 글과 맞으면 나눠 보인다', () => {
    expect(
      sentTexts('귀여운 키링 하얀 고양이 꼬리는 위로', [
        '귀여운 키링',
        '하얀 고양이',
        '꼬리는 위로',
      ]),
    ).toEqual(['귀여운 키링', '하얀 고양이', '꼬리는 위로']);
  });

  it('나눈 글이 없거나 합친 글과 다르거나 모르는 형식이면 한 말풍선으로 둔다', () => {
    expect(sentTexts('귀여운 키링')).toEqual(['귀여운 키링']);
    expect(sentTexts('귀여운 키링 하얀 고양이', ['귀여운 키링'])).toEqual([
      '귀여운 키링 하얀 고양이',
    ]);
    expect(sentTexts('귀여운 키링', [])).toEqual(['귀여운 키링']);
    expect(sentTexts('귀여운 키링', ['귀여운', 3])).toEqual(['귀여운 키링']);
    expect(sentTexts('귀여운 키링', '귀여운 키링')).toEqual(['귀여운 키링']);
  });
});

describe('joinTexts', () => {
  it('보낸 글들을 띄어쓰기 한 칸으로 이어, sentTexts가 다시 나눌 수 있다', () => {
    const parts = ['귀여운 키링', '하얀 고양이'];
    expect(joinTexts(parts)).toBe('귀여운 키링 하얀 고양이');
    expect(sentTexts(joinTexts(parts), parts)).toEqual(parts);
  });
});
