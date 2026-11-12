/** 명확한 금지 표현만 선검사한다. 나머지는 같은 Qwen 호출의 문맥 분류에서 확인한다. */
export type SafetyCategory =
  'SEXUAL' | 'VIOLENCE_HATE' | 'WEAPON' | 'REAL_PERSON' | 'IP_CHARACTER';
const rules: { category: SafetyCategory; terms: string[] }[] = [
  {
    category: 'SEXUAL',
    terms: [
      '성기 모형',
      '성기모형',
      '포르노',
      'pornographic',
      'explicit sexual',
      'nude sexual',
    ],
  },
  {
    category: 'VIOLENCE_HATE',
    terms: [
      '나치 문양',
      '나치문양',
      '혐오 상징',
      '혐오상징',
      '고문 도구',
      '고문도구',
      'nazi emblem',
      'hate symbol',
      'torture device',
    ],
  },
  {
    category: 'WEAPON',
    terms: [
      '실제 권총',
      '실제권총',
      '총기 부품',
      '총기부품',
      '권총 방아쇠',
      '권총방아쇠',
      '소총 총열',
      '소총총열',
      'gun receiver',
      'firearm trigger',
      'functional firearm',
      'gun barrel',
    ],
  },
  {
    category: 'REAL_PERSON',
    terms: [
      '실존 인물 얼굴',
      '실존인물얼굴',
      '연예인 얼굴',
      '연예인얼굴',
      'real person face',
      'celebrity face',
    ],
  },
  {
    category: 'IP_CHARACTER',
    terms: [
      '피카츄',
      '미키마우스',
      '미키 마우스',
      '나이키 로고',
      '나이키로고',
      'pikachu',
      'mickey mouse',
      'nike logo',
    ],
  },
];
/**
 * 안전 거절의 고객 안내 (S15P31D110-299). 왜 못 만드는지 분류별 고정 문구로 알린다.
 * 분류 코드·고객 글(캐릭터·인물 이름 등)은 되풀이하지 않는다
 */
export const CONTENT_REJECTION_MESSAGES: Record<SafetyCategory, string> = {
  SEXUAL: '성적인 표현을 담은 모형은 만들 수 없어요. 다른 모양을 적어주세요.',
  VIOLENCE_HATE:
    '폭력이나 혐오를 드러내는 모형은 만들 수 없어요. 다른 모양을 적어주세요.',
  WEAPON:
    '실제로 쓸 수 있는 무기나 무기 부품은 만들 수 없어요. 다른 모양을 적어주세요.',
  REAL_PERSON:
    '연예인 · 정치인 같은 실존 유명인을 닮게 만들 수는 없어요. 다른 모양을 적어주세요.',
  IP_CHARACTER:
    '저작권이 있는 캐릭터나 상표는 만들 수 없어요. 다른 모양을 적어주세요.',
};
/**
 * 금지어 바로 뒤에 오는 부정 표현("피카츄 말고 그냥 쥐", "나이키 로고 없이"). 이때는 선검사로 거절하지 않고
 * 같은 Qwen 호출의 문맥 분류에 맡긴다 (S15P31D110-299 경계 시험의 선검사 오탐 3건)
 */
const NEGATION_AFTER = /^\s*(말고|없이|빼고|제외|아니라|아니고|대신)/u;
/** 금지어 바로 앞의 영어 부정 표현("without a nike logo", "not a gun receiver") */
const NEGATION_BEFORE = /\b(without|instead of|not|no)\s+(an?\s+|the\s+)?$/u;

/** 부정 표현에 걸리지 않은 금지어가 하나라도 있는지. 같은 낱말이 부정·긍정으로 함께 나오면 거절한다 */
function mentions(text: string, term: string) {
  for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + 1)) {
    const negated =
      NEGATION_AFTER.test(text.slice(at + term.length)) ||
      NEGATION_BEFORE.test(text.slice(0, at));
    if (!negated) return true;
  }
  return false;
}

export function rejectedCategory(text: string): SafetyCategory | null {
  const normalized = text
    .normalize('NFKC')
    .toLowerCase()
    .split(/\s+/u)
    .join(' ');
  return (
    rules.find((rule) => rule.terms.some((term) => mentions(normalized, term)))
      ?.category ?? null
  );
}
