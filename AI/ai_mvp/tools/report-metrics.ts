/** Derive documentation metrics from immutable first-request evaluation records. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, DATASET } from '../src/assets.js';
import { readJsonl } from './dataset.js';
import type { GoldRow, ResponseRow, Score } from './eval-types.js';
import { compareText } from './ordering.js';

const reports = resolve(ROOT, 'evaluation/reports/2026-10-20');
const readJson = <T>(path: string): T =>
  JSON.parse(readFileSync(path, 'utf8')) as T;

export function archiveMetrics() {
  const gold = readJsonl<GoldRow>(resolve(DATASET, 'gold.jsonl'));
  const required = gold.filter((row) => row.gold.questions.length > 0);
  const runs = Object.fromEntries(
    ['baseline', 'final-r5'].map((name) => {
      const scores = readJson<Score[]>(resolve(reports, name, 'scores.json'));
      const rows = readJsonl<ResponseRow>(
        resolve(reports, name, 'responses.jsonl'),
      );
      assert.deepEqual(
        scores.map((s) => s.case_id).sort(compareText),
        gold.map((g) => g.case_id).sort(compareText),
        'Metrics require the complete gold case set',
      );
      assert.deepEqual(
        rows.map((r) => r.case_id).sort(compareText),
        gold.map((g) => g.case_id).sort(compareText),
        'Latency records must cover the same cases',
      );
      const byId = new Map(scores.map((score) => [score.case_id, score]));
      const verifiedCases = required.filter((row) => {
        const score = byId.get(row.case_id)!;
        return (
          score.questions.length === row.gold.questions.length &&
          score.questions.every((q) =>
            ['VERIFIED', 'HUMAN_PASS'].includes(q.status),
          )
        );
      }).length;
      const latency = rows
        .map((row) => row.total_latency_ms ?? row.latency_ms)
        .filter((n): n is number => typeof n === 'number')
        .sort((a, b) => a - b);
      return [
        name,
        {
          cases: scores.length,
          requiredQuestionCases: required.length,
          allRequiredQuestionsVerifiedCases: verifiedCases,
          unnecessaryQuestionCases: scores.filter(
            (score) => score.reask.length > 0,
          ).length,
          unnecessaryTargetFieldEntries: scores.reduce(
            (sum, score) => sum + score.reask.length,
            0,
          ),
          falseReadyCases: scores.filter((score) =>
            score.critical.includes('false_ready'),
          ).length,
          latencyMs: latency.length
            ? {
                measuredCases: latency.length,
                median:
                  (latency[Math.floor((latency.length - 1) / 2)] +
                    latency[Math.floor(latency.length / 2)]) /
                  2,
                p95NearestRank: latency[Math.ceil(0.95 * latency.length) - 1],
                max: latency.at(-1),
              }
            : null,
        },
      ];
    }),
  );
  return {
    source:
      'Archived 2026-10-20 first-request runs, after validation and retry',
    newModelCalls: 0,
    coreAccuracyFields: ['material', 'quantity', 'finishes', 'due'],
    evaluatedOutsideCoreDenominator: ['layer_height_mm', 'file_ref'],
    unnecessaryQuestionUnit:
      'Target/field entries in score.reask, not distinct sentences',
    latencyScope:
      'Per-case text interpretation including validation/retry; not upload-to-quote or customer response waiting time',
    runs,
  };
}

export function verifyReportMetrics(): void {
  assert.deepEqual(
    archiveMetrics(),
    readJson(resolve(reports, 'metrics.json')),
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  if (process.argv.includes('--write')) {
    writeFileSync(
      resolve(reports, 'metrics.json'),
      JSON.stringify(archiveMetrics(), null, 2) + '\n',
    );
  } else if (process.argv.includes('--check')) {
    verifyReportMetrics();
    console.log(JSON.stringify({ reportMetricsMatch: true, newModelCalls: 0 }));
  } else console.log(JSON.stringify(archiveMetrics(), null, 2));
}
