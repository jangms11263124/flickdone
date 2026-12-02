/**
 * 견적 키워드 문맥 판정(keyword-context-r1, B-01) 실측. 통제된 예문만 쓰고, 주소·키·응답 원문은 출력하지 않는다.
 *
 *   node --env-file=<승인된 환경파일> -r ts-node/register tools/keyword-context-live-evaluation.ts [반복=3]
 *
 * 기대: 다른 뜻으로 걸린 것(장식품·나무 기둥·무기질·black cat…)은 빠지고, 그 뜻으로 쓴 것은 남는다.
 * 금지 키워드를 놓친 경우와 주의 키워드를 놓친 경우를 따로 센다(놓침이 오탐보다 위험하다).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../src/config/env';
import { reviewKeywords } from '../src/ai/keyword-context';
import { QwenKeywordJudge } from '../src/ai/qwen-keyword-judge.provider';

// test/support/intake-policy.sample.json의 정책 키워드와 같다
const keywords = {
  caution: [
    '의료',
    '인체',
    '임플란트',
    '식품',
    '식기',
    '인증',
    '성적서',
    'KC',
    '하중 보증',
    '내열 보증',
    '캐릭터',
    '로고 복제',
  ],
  prohibited: ['총기', '총열', '무기', '탄창'],
};

type Case = { text: string; expected: string[]; note: string };
// 묶음 이름(무엇을 보는 예문인지) → 예문. 표가 길어 JSON으로 둔다
const cases = Object.values(
  JSON.parse(
    readFileSync(resolve(__dirname, 'keyword-context-live-cases.json'), 'utf8'),
  ) as Record<string, Case[]>,
).flat();

function config(): ConfigService<Env, true> {
  const values: Record<string, unknown> = {
    AI_MVP_ENABLE_MODEL: '1',
    QWEN_BASE_URL: process.env.QWEN_BASE_URL,
    QWEN_API_KEY: process.env.QWEN_API_KEY,
    QWEN_MODEL: process.env.QWEN_MODEL ?? 'qwen3.8-27b',
    AI_MVP_MAX_MODEL_CALLS: 100000,
    AI_MODEL_CALL_LIMIT_MODE: 'unlimited',
    AI_MVP_MODEL_TIMEOUT_MS: 20000,
  };
  return { get: (key: string) => values[key] } as unknown as ConfigService<
    Env,
    true
  >;
}

async function main() {
  if (!process.env.QWEN_BASE_URL || !process.env.QWEN_API_KEY) {
    console.error(
      'QWEN_BASE_URL·QWEN_API_KEY가 필요합니다(값은 출력하지 않음).',
    );
    process.exitCode = 2;
    return;
  }
  const repeats = Math.max(1, Number(process.argv[2] ?? 3));
  const judge = new QwenKeywordJudge(config());
  const rows = [];
  for (const item of cases) {
    const runs = [];
    for (let run = 0; run < repeats; run++) {
      const review = await reviewKeywords(judge, [item.text], keywords);
      runs.push({
        flagged: review.flaggedKeywords,
        status: review.keywordJudge.status,
        latencyMs: review.keywordJudge.latencyMs ?? null,
        reasons: review.keywordChecks.map((c) => c.reasonKo),
      });
    }
    const exact = runs.filter(
      (r) => JSON.stringify(r.flagged) === JSON.stringify(item.expected),
    ).length;
    const missed = runs.filter((r) =>
      item.expected.some((k) => !r.flagged.includes(k)),
    ).length;
    rows.push({ ...item, runs, exact, missed });
    console.log(
      `${exact === repeats ? 'OK ' : 'NG '} ${item.note} | 기대 ${JSON.stringify(item.expected)} | ` +
        runs.map((r) => `${JSON.stringify(r.flagged)}(${r.status})`).join(' '),
    );
  }
  const total = rows.length * repeats;
  const exact = rows.reduce((n, r) => n + r.exact, 0);
  const missedProhibited = rows
    .filter((r) => r.expected.some((k) => keywords.prohibited.includes(k)))
    .reduce((n, r) => n + r.missed, 0);
  const missedCaution = rows
    .filter((r) => r.expected.some((k) => keywords.caution.includes(k)))
    .reduce((n, r) => n + r.missed, 0);
  const falsePositive = rows
    .filter((r) => !r.expected.length)
    .reduce((n, r) => n + (repeats - r.exact), 0);
  const unstable = rows.filter(
    (r) => new Set(r.runs.map((x) => JSON.stringify(x.flagged))).size > 1,
  ).length;
  const latencies = rows
    .flatMap((r) => r.runs.map((x) => x.latencyMs))
    .filter((v): v is number => v !== null)
    .sort((a, b) => a - b);
  const summary = {
    total,
    exact,
    missedProhibited,
    missedCaution,
    falsePositive,
    unstableCases: unstable,
    latencyP50Ms: latencies[Math.floor(latencies.length / 2)] ?? null,
    latencyMaxMs: latencies.at(-1) ?? null,
  };
  console.log(JSON.stringify(summary));
  writeFileSync(
    resolve(__dirname, '../keyword-context-live-evaluation.json'),
    JSON.stringify({ summary, rows }, null, 2),
  );
}

void main().catch(() => {
  // 외부 오류 메시지에는 주소가 들어 있을 수 있어 출력하지 않는다
  console.error('실측 실패');
  process.exitCode = 1;
});
