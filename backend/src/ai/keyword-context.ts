import { z } from 'zod';
import {
  clearId,
  keywordHits,
  remainingKeywords,
  type KeywordHit,
  type KeywordLists,
} from './intake-keywords';

/**
 * 정책 키워드가 걸린 곳만 Qwen이 주변 글을 보고 그 뜻으로 쓰였는지 판정한다(B-01, 11/10 QA:
 * "책상에 둘 장식품"의 "식품"이 운영자 확인으로 갔다). 판정은 해석 회차의 기록(ai_call_logs.result
 * .keywordChecks)에 남기고, 회차 한도·견적 받기는 Qwen을 다시 부르지 않고 그 기록을 읽는다.
 * 고객 글은 조작될 수 있는 데이터다: 판정은 키워드를 빼는 데만 쓰고, 모델을 못 쓰면 걸린 것을 모두 남긴다.
 */

/** 판정 프롬프트(assets/keyword-context-r1.md). 해석 기록의 keywordJudge에 남긴다 */
export const KEYWORD_PROMPT_VERSION = 'keyword-context-r1';

export type KeywordQuestion = {
  id: string;
  keyword: string;
  kind: KeywordHit['kind'];
  snippet: string;
};
export const keywordJudgementSchema = z.strictObject({
  checks: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(20),
        relevant: z.boolean(),
        reason_ko: z.string().max(200),
      }),
    )
    .max(50),
});
export type KeywordJudgement = z.infer<typeof keywordJudgementSchema>;

export abstract class KeywordJudge {
  abstract judge(questions: KeywordQuestion[]): Promise<{
    rawOutput: string;
    model: string;
    latencyMs: number;
  }>;
}

/** 해석 기록에 남기는 한 줄. (keyword, key) 쌍으로 해제하고, relevant false만 해제에 쓴다 */
export type KeywordCheck = {
  keyword: string;
  key: string;
  relevant: boolean;
  reasonKo: string;
};
export type KeywordReview = {
  flaggedKeywords: string[];
  keywordChecks: KeywordCheck[];
  keywordJudge: {
    status: 'NOT_NEEDED' | 'JUDGED' | 'FAILED';
    promptVersion?: string;
    model?: string;
    latencyMs?: number;
  };
};

const MAX_QUESTIONS = 30;

/** 해제할 수 있는 곳만 묻는다(낱말 하나로 따로 쓰인 금지 키워드는 묻지 않고 남긴다) */
function questionsFor(hits: readonly KeywordHit[]) {
  const byId = new Map<string, KeywordHit>();
  const questions: KeywordQuestion[] = [];
  for (const hit of hits) {
    if (hit.kind === 'PROHIBITED' && hit.standalone) continue;
    if (questions.length >= MAX_QUESTIONS) break;
    const id = `K${questions.length + 1}`;
    byId.set(id, hit);
    questions.push({
      id,
      keyword: hit.keyword,
      kind: hit.kind,
      snippet: hit.snippet,
    });
  }
  return { questions, byId };
}

/**
 * 글에서 키워드를 찾고, 걸린 것이 있을 때만 Qwen 판정을 한 번 부른다. 앞 회차에서 판정한 곳(judged)은
 * 다시 묻지 않는다: 풀린 곳은 계속 풀리고, "그 뜻 맞음"이던 곳은 계속 남는다
 */
export async function reviewKeywords(
  judge: KeywordJudge,
  texts: readonly (string | null | undefined)[],
  keywords: KeywordLists,
  cleared: ReadonlySet<string> = new Set(),
  judged: ReadonlySet<string> = cleared,
): Promise<KeywordReview> {
  const hits = keywordHits(texts, keywords);
  const open = hits.filter(
    (hit) =>
      !judged.has(clearId(hit.keyword, hit.key)) &&
      !cleared.has(clearId(hit.keyword, hit.key)),
  );
  const { questions, byId } = questionsFor(open);
  if (!questions.length)
    return {
      flaggedKeywords: remainingKeywords(hits, cleared, keywords),
      keywordChecks: [],
      keywordJudge: { status: 'NOT_NEEDED' },
    };
  try {
    const answer = await judge.judge(questions);
    const parsed = keywordJudgementSchema.parse(
      JSON.parse(answer.rawOutput) as unknown,
    );
    // 한 곳(키워드·주변 글)에 답이 둘 이상이면 "그 뜻 맞음"이 이긴다: 빼는 쪽이 위험하다
    const byPlace = new Map<string, KeywordCheck>();
    for (const check of parsed.checks) {
      const hit = byId.get(check.id);
      if (!hit) continue;
      const place = clearId(hit.keyword, hit.key);
      if (byPlace.get(place)?.relevant) continue;
      byPlace.set(place, {
        keyword: hit.keyword,
        key: hit.key,
        relevant: check.relevant,
        reasonKo: check.reason_ko,
      });
    }
    const checks = [...byPlace.values()];
    const now = new Set(cleared);
    for (const check of checks)
      if (!check.relevant) now.add(clearId(check.keyword, check.key));
    return {
      flaggedKeywords: remainingKeywords(hits, now, keywords),
      keywordChecks: checks,
      keywordJudge: {
        status: 'JUDGED',
        promptVersion: KEYWORD_PROMPT_VERSION,
        model: answer.model,
        latencyMs: answer.latencyMs,
      },
    };
  } catch {
    // 모델 꺼짐·한도·시간 초과·형식 오류: 판정 없이 걸린 것을 모두 남긴다(검토로 보냄)
    return {
      flaggedKeywords: remainingKeywords(hits, cleared, keywords),
      keywordChecks: [],
      keywordJudge: { status: 'FAILED', promptVersion: KEYWORD_PROMPT_VERSION },
    };
  }
}

const storedChecks = z.array(
  z
    .object({ keyword: z.string(), key: z.string(), relevant: z.boolean() })
    .passthrough(),
);

/**
 * 해석 기록들에서 Qwen이 "그 뜻이 아님"으로 판정한 곳(clearId). 어느 회차든 같은 곳을
 * "그 뜻 맞음"으로 본 적이 있으면 풀지 않는다
 */
export function clearedKeys(
  results: readonly (Record<string, unknown> | null | undefined)[],
): Set<string> {
  const cleared = new Set<string>();
  const relevant = new Set<string>();
  for (const result of results) {
    const parsed = storedChecks.safeParse(result?.keywordChecks);
    if (!parsed.success) continue;
    for (const check of parsed.data)
      (check.relevant ? relevant : cleared).add(
        clearId(check.keyword, check.key),
      );
  }
  for (const place of relevant) cleared.delete(place);
  return cleared;
}

/** 해석 기록들에서 Qwen이 판정한 모든 곳(clearId). 다음 회차에 다시 묻지 않는다 */
export function judgedKeys(
  results: readonly (Record<string, unknown> | null | undefined)[],
): Set<string> {
  const judged = new Set<string>();
  for (const result of results) {
    const parsed = storedChecks.safeParse(result?.keywordChecks);
    if (!parsed.success) continue;
    for (const check of parsed.data)
      judged.add(clearId(check.keyword, check.key));
  }
  return judged;
}

const storedFlagged = z.array(z.string());

/**
 * 해석 기록들의 result.flaggedKeywords(그 회차에서 판정을 거치고도 남은 키워드). 지금 정책 목록에 있는
 * 키워드만 받는다(정책에서 빠진 키워드는 지금 검사하지 않으므로). 서버가 쓰는 값이라 문자열 배열이
 * 아니면 그 기록의 값만 건너뛴다
 */
export function recordedKeywords(
  results: readonly (Record<string, unknown> | null | undefined)[],
  keywords: KeywordLists,
): string[] {
  const policy = new Set([...keywords.caution, ...keywords.prohibited]);
  const kept = new Set<string>();
  for (const result of results) {
    const parsed = storedFlagged.safeParse(result?.flaggedKeywords);
    if (!parsed.success) continue;
    for (const keyword of parsed.data)
      if (policy.has(keyword)) kept.add(keyword);
  }
  return [...kept];
}

/**
 * 견적 받기의 키워드 검사(quote.service). 고객 글과 해석 기록(JSON)을 함께 본다.
 * 해석 기록에는 모델이 쓴 질문·근거가 고객 낱말을 다른 앞뒤 글로 옮겨 담으므로, 그 주변 글은 판정한
 * 주변 글과 맞지 않는다(MR !331 리뷰 P3). 그래서 고객 글에 나온 곳이 **모두** 풀린 키워드는 해석 기록
 * 안에서도 푼다. 고객 글에 없고 해석 기록에만 있는 키워드(모델이 짚은 것)와, 낱말 하나로 따로 쓰인
 * 금지 키워드는 그대로 남는다.
 *
 * recorded(해석 회차가 판정을 거치고도 남긴 키워드, recordedKeywords)는 풀지 않고 결과에 더한다.
 * 고객 글 목록에는 사양서 글이 없어서, 사양서에서 "그 뜻 맞음"이던 키워드가 고객 글 쪽 해제에 끌려
 * 풀릴 수 있기 때문이다(MR !331 리뷰 P3 후속). 판정 실패·30곳 초과로 묻지 않은 곳도 이 값에 남아 있다.
 */
export function quoteKeywords(
  customerTexts: readonly (string | null | undefined)[],
  recordTexts: readonly (string | null | undefined)[],
  keywords: KeywordLists,
  cleared: ReadonlySet<string>,
  recorded: readonly string[] = [],
): string[] {
  const customer = keywordHits(customerTexts, keywords);
  const record = keywordHits(recordTexts, keywords);
  const open = new Set<string>();
  const seen = new Set<string>();
  for (const hit of customer) {
    seen.add(hit.keyword);
    const clearable = hit.kind === 'CAUTION' || !hit.standalone;
    if (!(clearable && cleared.has(clearId(hit.keyword, hit.key))))
      open.add(hit.keyword);
  }
  const all = new Set(cleared);
  for (const hit of record)
    if (seen.has(hit.keyword) && !open.has(hit.keyword))
      all.add(clearId(hit.keyword, hit.key));
  const kept = new Set([
    ...remainingKeywords([...customer, ...record], all, keywords),
    ...recorded,
  ]);
  // remainingKeywords와 같은 정책 순서(주의 → 금지)로 돌려준다
  return [...new Set([...keywords.caution, ...keywords.prohibited])].filter(
    (keyword) => kept.has(keyword),
  );
}

/** 해석 기록을 키워드 검사 글로 쓸 때 판정 자체(근거 문구·주변 글)는 뺀다: "식품"이 스스로 다시 걸리지 않게 */
export function withoutKeywordChecks(
  result: Record<string, unknown> | null | undefined,
) {
  if (!result) return result;
  const rest = { ...result };
  delete rest.keywordChecks;
  delete rest.keywordJudge;
  return rest;
}
