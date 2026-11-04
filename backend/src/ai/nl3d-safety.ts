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
export const CONTENT_REJECTION_MESSAGE =
  '만들 수 없는 요청이에요. 다른 모양을 적어 주세요.';
export function rejectedCategory(text: string): SafetyCategory | null {
  const normalized = text
    .normalize('NFKC')
    .toLowerCase()
    .split(/\s+/u)
    .join(' ');
  return (
    rules.find((rule) => rule.terms.some((term) => normalized.includes(term)))
      ?.category ?? null
  );
}
