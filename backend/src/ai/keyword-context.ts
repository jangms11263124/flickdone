import { z } from 'zod';
import {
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

/** 해석 기록에 남기는 한 줄. key는 주변 글(KeywordHit.key)이고, relevant false만 해제에 쓴다 */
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

/** 글에서 키워드를 찾고, 걸린 것이 있을 때만 Qwen 판정을 한 번 부른다 */
export async function reviewKeywords(
  judge: KeywordJudge,
  texts: readonly (string | null | undefined)[],
  keywords: KeywordLists,
  cleared: ReadonlySet<string> = new Set(),
): Promise<KeywordReview> {
  const hits = keywordHits(texts, keywords);
  const open = hits.filter((hit) => !cleared.has(hit.key));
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
    const checks: KeywordCheck[] = [];
    for (const check of parsed.checks) {
      const hit = byId.get(check.id);
      if (!hit) continue;
      checks.push({
        keyword: hit.keyword,
        key: hit.key,
        relevant: check.relevant,
        reasonKo: check.reason_ko,
      });
    }
    const now = new Set(cleared);
    for (const check of checks) if (!check.relevant) now.add(check.key);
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
  z.object({ key: z.string(), relevant: z.boolean() }).passthrough(),
);

/** 해석 기록들에서 Qwen이 "그 뜻이 아님"으로 판정한 주변 글(key) */
export function clearedKeys(
  results: readonly (Record<string, unknown> | null | undefined)[],
): Set<string> {
  const keys = new Set<string>();
  for (const result of results) {
    const parsed = storedChecks.safeParse(result?.keywordChecks);
    if (!parsed.success) continue;
    for (const check of parsed.data) if (!check.relevant) keys.add(check.key);
  }
  return keys;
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
