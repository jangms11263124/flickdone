import type { ReviewSetting } from '../api/masters-api';
import { compareUtf16 } from './compare-text';

/**
 * 주의·금지 키워드 목록. 서버는 글자 목록(앞뒤 공백을 뺀 1자 이상)만 요구하고, 견적 받기 때 공백·대소문자를 무시한
 * 부분 일치로 판정한다(docs/erd.md 4.13). draft는 입력 칸에 적어 둔 글자로, 추가를 눌러야 목록에 들어가고 저장 값에는 들어가지 않는다.
 */
export type KeywordsForm = {
  keywords: string[];
  prohibitedKeywords: string[];
  draftKeyword: string;
  draftProhibited: string;
};

export type KeywordsField = 'keywords' | 'prohibitedKeywords';
export type KeywordsErrors = Partial<Record<KeywordsField, string>>;
export type KeywordList = 'keywords' | 'prohibitedKeywords';

export const KEYWORDS_FIELD_LABEL: Record<KeywordsField, string> = {
  keywords: '주의 키워드',
  prohibitedKeywords: '금지 키워드',
};

/**
 * 화면 한도. 서버는 길이·개수 제한이 없지만 키워드 목록은 AI 해석에 그대로 넘어가므로(erd 4.13)
 * 너무 길거나 많은 목록이 해석 입력을 부풀리지 않게 건다.
 */
export const KEYWORD_LIMITS = { length: 50, count: 100 } as const;

/** 서버가 판정할 때처럼 공백과 대소문자를 무시한 비교용 글자 */
function key(text: string): string {
  return text.replaceAll(/\s+/g, '').toLowerCase();
}

export function keywordsToForm(setting: ReviewSetting): KeywordsForm {
  return {
    keywords: [...setting.keywords],
    prohibitedKeywords: [...setting.prohibited_keywords],
    draftKeyword: '',
    draftProhibited: '',
  };
}

type AddResult = { ok: true; list: string[] } | { ok: false; error: string };

/**
 * 키워드 하나를 목록에 더한다. 빈 값 · 너무 긴 값 · 목록이 가득 참 · 같은 목록의 중복(공백·대소문자 무시)은 거절한다.
 * 반대 목록에 이미 있는 키워드도 거절한다: 주의(검토)와 금지(반려)에 함께 있으면 어느 쪽이 맞는지 알 수 없다.
 */
export function addKeyword(
  list: readonly string[],
  other: readonly string[],
  text: string,
  otherName: string,
): AddResult {
  const word = text.trim();
  if (!word) return { ok: false, error: '추가할 키워드를 입력해주세요.' };
  if (word.length > KEYWORD_LIMITS.length) {
    return {
      ok: false,
      error: `키워드는 ${KEYWORD_LIMITS.length}자 이내로 입력해주세요.`,
    };
  }
  if (list.length >= KEYWORD_LIMITS.count) {
    return {
      ok: false,
      error: `키워드는 ${KEYWORD_LIMITS.count}개까지 등록할 수 있어요.`,
    };
  }
  const wanted = key(word);
  if (list.some((item) => key(item) === wanted)) {
    return { ok: false, error: '이미 등록된 키워드예요.' };
  }
  if (other.some((item) => key(item) === wanted)) {
    return { ok: false, error: `이미 ${otherName}에 등록된 키워드예요.` };
  }
  return { ok: true, list: [...list, word] };
}

export type KeywordsResult =
  { ok: true; value: ReviewSetting } | { ok: false; errors: KeywordsErrors };

/**
 * 입력을 서버 형식으로 바꾼다. 이 폼에 없는 REVIEW 항목(금액·수량 기준 등)은 처음 값을 그대로 담는다.
 * 추가를 누르지 않은 채 저장하면 그 글자만 조용히 빠지므로 막고 알려 준다.
 */
export function validateKeywordsForm(
  form: KeywordsForm,
  initial: ReviewSetting,
): KeywordsResult {
  const errors: KeywordsErrors = {};
  const pending = (field: KeywordsField, draft: string, label: string) => {
    const word = draft.trim();
    if (word) {
      errors[field] =
        `적어 둔 ‘${word}’가 아직 ${label} 목록에 없어요. ‘추가’를 눌러 목록에 넣은 뒤 저장해주세요. 넣지 않으려면 입력 칸을 비워주세요.`;
    }
  };
  pending('keywords', form.draftKeyword, '주의 키워드');
  pending('prohibitedKeywords', form.draftProhibited, '금지 키워드');
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      ...initial,
      keywords: [...form.keywords],
      prohibited_keywords: [...form.prohibitedKeywords],
    },
  };
}

/** 목록이 같은지(순서는 무시). 판정에 순서는 영향이 없다 */
function sameList(a: readonly string[], b: readonly string[]): boolean {
  return (
    [...a].sort(compareUtf16).join('\n') ===
    [...b].sort(compareUtf16).join('\n')
  );
}

export function changedKeywordsFormFields(
  form: KeywordsForm,
  initial: KeywordsForm,
): KeywordsField[] {
  const changed: KeywordsField[] = [];
  // 목록에 넣지 않은 글자가 남아 있으면 저장 버튼을 눌러 이유를 볼 수 있게 변경으로 본다
  if (
    form.draftKeyword.trim() !== '' ||
    !sameList(form.keywords, initial.keywords)
  ) {
    changed.push('keywords');
  }
  if (
    form.draftProhibited.trim() !== '' ||
    !sameList(form.prohibitedKeywords, initial.prohibitedKeywords)
  ) {
    changed.push('prohibitedKeywords');
  }
  return changed;
}

/** 서버 필드 이름 → 입력 칸 (서버 오류 경로 연결용) */
export const KEYWORDS_SERVER_FIELDS = {
  keywords: 'keywords',
  prohibited_keywords: 'prohibitedKeywords',
} as const satisfies Record<string, KeywordsField>;
