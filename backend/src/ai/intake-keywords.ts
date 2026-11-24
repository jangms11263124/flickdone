import type { IntakeInput } from './intake.types';

/**
 * 정책 키워드 검사. 공백을 지우고 비교한다: 사양서 전사는 "의 료 기기"처럼 글자 사이가 벌어지므로
 * 낱말 단위로 좁히면 놓친다. 대신 "장식품"의 "식품", "나무 기둥"의 "무기"처럼 넓게 걸린 것은
 * Qwen이 주변 글을 보고 판정한다(keyword-context.ts). 여기서는 걸린 곳과 주변 글만 찾는다.
 */

export type KeywordKind = 'CAUTION' | 'PROHIBITED';
export type KeywordLists = {
  caution: readonly string[];
  prohibited: readonly string[];
};

/** 걸린 한 곳. key는 주변 글을 공백 없이 정규화한 값으로, 같은 문장이면 어디서 읽어도 같다 */
export type KeywordHit = {
  keyword: string;
  kind: KeywordKind;
  /** 원문 주변 글(정규화, 앞뒤 약 20자) */
  snippet: string;
  key: string;
  /** 낱말 하나로 따로 쓰였는지: 공백 없이 이어져 있고 앞뒤가 글자·숫자가 아님 */
  standalone: boolean;
};

const WINDOW = 20;
const compact = (text: string) =>
  text.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, '');
const wordChar = /[\p{L}\p{N}]/u;

/** 공백을 뺀 글과, 그 글자마다 원래(정규화한) 글의 위치 */
function indexed(raw: string) {
  const source = raw.normalize('NFKC');
  let text = '';
  const at: number[] = [];
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!;
    if (/\s/.test(char)) continue;
    const lower = char.toLocaleLowerCase();
    text += lower;
    // 소문자로 길어진 글자("İ" → 2칸)는 칸마다 같은 원래 위치를 둔다
    at.push(...Array.from({ length: lower.length }, () => i));
  }
  return { source, text, at };
}

/** 키워드 목록의 순서(주의 → 금지, 중복 없음). 결과를 이 순서로 돌려준다 */
function kindsOf(keywords: KeywordLists) {
  const kinds = new Map<string, KeywordKind>();
  for (const keyword of keywords.caution) kinds.set(keyword, 'CAUTION');
  for (const keyword of keywords.prohibited) kinds.set(keyword, 'PROHIBITED');
  return kinds;
}

/** 원래 글의 [start, end) 자리에 걸린 한 곳 */
function hitAt(
  source: string,
  start: number,
  end: number,
  keyword: string,
  kind: KeywordKind,
): KeywordHit {
  const standalone =
    !/\s/.test(source.slice(start, end)) &&
    !wordChar.test(source[start - 1] ?? '') &&
    !wordChar.test(source[end] ?? '');
  const snippet = source
    .slice(Math.max(0, start - WINDOW), end + WINDOW)
    .replace(/\s+/g, ' ')
    .trim();
  return {
    keyword,
    kind,
    snippet,
    key: compact(snippet),
    standalone,
  };
}

/** 글 하나에서 키워드 하나가 걸린 곳을 모두 hits에 더한다(seen으로 같은 곳은 한 번만) */
function addKeywordHits(
  { source, text, at }: ReturnType<typeof indexed>,
  keyword: string,
  kind: KeywordKind,
  seen: Set<string>,
  hits: KeywordHit[],
) {
  const key = compact(keyword);
  if (!key) return;
  for (
    let found = text.indexOf(key);
    found >= 0;
    found = text.indexOf(key, found + 1)
  ) {
    const start = at[found]!;
    const end = at[found + key.length - 1]! + 1;
    const hit = hitAt(source, start, end, keyword, kind);
    const id = `${keyword}\u0000${hit.key}\u0000${String(hit.standalone)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    hits.push(hit);
  }
}

/** 글 하나하나에서 키워드가 걸린 곳을 모두 찾는다(글끼리 이어 붙이지 않는다) */
export function keywordHits(
  texts: readonly (string | null | undefined)[],
  keywords: KeywordLists,
): KeywordHit[] {
  const kinds = kindsOf(keywords);
  const hits: KeywordHit[] = [];
  const seen = new Set<string>();
  for (const raw of texts) {
    if (!raw) continue;
    const indexedText = indexed(raw);
    for (const [keyword, kind] of kinds)
      addKeywordHits(indexedText, keyword, kind, seen, hits);
  }
  return hits;
}

/** 해석 입력에서 검사하는 글: 고객 글·대화·백엔드 메모·사양서 쪽 */
export function intakeTexts(input: IntakeInput): string[] {
  return [
    input.text,
    ...input.history.map((entry) => entry.answer),
    ...(input.keywordTexts ?? []),
    ...(input.specPages ?? []).map((page) => page.text),
  ];
}

/**
 * 해제 기록 한 칸: 키워드와 주변 글의 쌍. 주변 글만으로 풀면 짧은 글에서 앞뒤 창이 글 전체가 되어,
 * "장식품"의 식품을 풀 때 같은 글의 "의료"까지 풀린다(MR !331 리뷰 P1)
 */
export const clearId = (keyword: string, key: string) =>
  `${keyword}\u0000${key}`;

/**
 * 판정으로 걸러 낸 뒤 남는 키워드(목록 순서). cleared는 Qwen이 "그 뜻이 아님"으로 본 곳(clearId)이다.
 * - 주의 키워드: 걸린 곳이 모두 해제되면 뺀다.
 * - 금지 키워드: 낱말 하나로 따로 쓰인 곳("총기 부품")은 판정과 상관없이 남기고, 다른 낱말 안이나
 *   낱말 사이에 걸린 곳("무기질", "나무 기둥")만 해제할 수 있다. 놓치는 비용이 크기 때문이다.
 */
export function remainingKeywords(
  hits: readonly KeywordHit[],
  cleared: ReadonlySet<string>,
  keywords: KeywordLists,
): string[] {
  const kept = new Set<string>();
  for (const hit of hits) {
    const clearable = hit.kind === 'CAUTION' || !hit.standalone;
    if (!(clearable && cleared.has(clearId(hit.keyword, hit.key))))
      kept.add(hit.keyword);
  }
  return [...kindsOf(keywords).keys()].filter((keyword) => kept.has(keyword));
}

/** 판정 없이 걸린 키워드 전부(모델을 쓸 수 없을 때, 안전한 쪽) */
export function findKeywords(input: IntakeInput): string[] {
  return remainingKeywords(
    keywordHits(intakeTexts(input), input.keywords),
    new Set(),
    input.keywords,
  );
}
