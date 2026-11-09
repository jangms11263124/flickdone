import { describe, expect, it } from 'vitest';
import type { ReviewSetting } from '../api/masters-api';
import { samplePolicy } from '../test/sample-policy';
import {
  addKeyword,
  changedKeywordsFormFields,
  KEYWORD_LIMITS,
  keywordsToForm,
  validateKeywordsForm,
} from './keywords-form';

const initial: ReviewSetting = {
  ...samplePolicy.settings.REVIEW,
  keywords: ['의료', 'FDA'],
  prohibited_keywords: ['총기'],
};
const add = (
  text: string,
  list: string[] = initial.keywords,
  other: string[] = initial.prohibited_keywords,
) => addKeyword(list, other, text, '금지 키워드');

describe('키워드 추가', () => {
  it('앞뒤 공백을 빼고 목록 끝에 더한다', () => {
    expect(add('  식품  ')).toEqual({
      ok: true,
      list: ['의료', 'FDA', '식품'],
    });
  });

  it('빈 값 · 공백뿐인 값은 거절한다', () => {
    expect(add('')).toEqual({
      ok: false,
      error: '추가할 키워드를 입력해주세요.',
    });
    expect(add('   ')).toMatchObject({ ok: false });
  });

  it(`${KEYWORD_LIMITS.length}자까지 받고 넘으면 거절한다`, () => {
    expect(add('가'.repeat(KEYWORD_LIMITS.length))).toMatchObject({ ok: true });
    expect(add('가'.repeat(KEYWORD_LIMITS.length + 1))).toEqual({
      ok: false,
      error: '키워드는 50자 이내로 입력해주세요.',
    });
  });

  it(`${KEYWORD_LIMITS.count}개까지 받는다`, () => {
    const full = Array.from(
      { length: KEYWORD_LIMITS.count },
      (_, index) => `단어${index}`,
    );
    expect(add('새글자', full)).toEqual({
      ok: false,
      error: '키워드는 100개까지 등록할 수 있어요.',
    });
  });

  it('같은 목록의 중복은 공백 · 대소문자를 무시하고 거절한다 (서버 판정과 같은 기준)', () => {
    expect(add('fda')).toEqual({ ok: false, error: '이미 등록된 키워드예요.' });
    expect(add(' 의 료 ')).toEqual({
      ok: false,
      error: '이미 등록된 키워드예요.',
    });
  });

  it('반대 목록에 있는 키워드는 거절한다 (주의와 금지에 함께 있으면 어느 쪽인지 알 수 없다)', () => {
    expect(add('총기')).toEqual({
      ok: false,
      error: '이미 금지 키워드에 등록된 키워드예요.',
    });
  });
});

describe('키워드 폼', () => {
  const form = keywordsToForm(initial);

  it('처음 목록을 복사해 보인다', () => {
    expect(form).toEqual({
      keywords: ['의료', 'FDA'],
      prohibitedKeywords: ['총기'],
      draftKeyword: '',
      draftProhibited: '',
    });
    expect(form.keywords).not.toBe(initial.keywords);
  });

  it('고치지 않으면 처음 값 전체를 그대로 보낸다 (금액 · 수량 기준 등 다른 REVIEW 항목 포함)', () => {
    expect(validateKeywordsForm(form, initial)).toEqual({
      ok: true,
      value: initial,
    });
  });

  it('바꾼 목록만 보내고 나머지 REVIEW 항목은 처음 값을 둔다', () => {
    const result = validateKeywordsForm(
      { ...form, keywords: ['식품'], prohibitedKeywords: [] },
      initial,
    );
    expect(result).toEqual({
      ok: true,
      value: { ...initial, keywords: ['식품'], prohibited_keywords: [] },
    });
  });

  it('추가를 누르지 않은 글자가 남아 있으면 저장하지 않고 알려 준다', () => {
    const result = validateKeywordsForm(
      { ...form, draftKeyword: '식품', draftProhibited: ' 무기 ' },
      initial,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.keywords).toContain(
      '‘식품’가 아직 주의 키워드 목록에 없어요',
    );
    expect(result.errors.prohibitedKeywords).toContain(
      '‘무기’가 아직 금지 키워드 목록에 없어요',
    );
  });

  it('바뀐 목록을 알려 준다 (순서만 다르면 바뀐 것이 아니다)', () => {
    expect(changedKeywordsFormFields(form, form)).toEqual([]);
    expect(
      changedKeywordsFormFields({ ...form, keywords: ['FDA', '의료'] }, form),
    ).toEqual([]);
    expect(
      changedKeywordsFormFields(
        { ...form, prohibitedKeywords: ['총기', '무기'] },
        form,
      ),
    ).toEqual(['prohibitedKeywords']);
  });

  it('목록에 넣지 않은 글자가 남아 있으면 바뀐 것으로 본다 (저장을 눌러 이유를 볼 수 있게)', () => {
    expect(
      changedKeywordsFormFields({ ...form, draftProhibited: '무기' }, form),
    ).toEqual(['prohibitedKeywords']);
  });
});
