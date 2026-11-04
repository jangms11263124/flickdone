import { findKeywords } from './intake-keywords';
import { intakeInput } from '../../test/support/intake.fixture';

describe('사양서 정책 키워드', () => {
  it('고객 글에 없는 사양서 키워드도 모든 쪽에서 정규화해 검사한다', () => {
    const input = intakeInput();
    input.text = '사양서대로 해 주세요';
    input.history = [];
    input.keywordTexts = [];
    input.keywords = { caution: ['의료'], prohibited: ['총기'] };
    input.specPages = [
      { page: 1, text: '용도: 의 료 기기' },
      { page: 2, text: '총기 부품' },
    ];
    expect(findKeywords(input)).toEqual(['의료', '총기']);
    input.specPages = [{ page: 1, text: '회색 2개' }];
    expect(findKeywords(input)).toEqual([]);
  });
});
