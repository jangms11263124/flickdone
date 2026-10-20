/** Offline scoring only. No model provider is imported or called. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../src/assets.js';
import { loadDataset, readJsonl } from './dataset.js';
import { normalize, goldServerView } from './normalize.js';
import { CORE_FIELDS, scoreRequest } from './rubric.js';
import type { ResponseRow, Score } from './eval-types.js';

export const counts = (items: string[]): Record<string, number> =>
  items.reduce<Record<string, number>>((out, item) => {
    out[item] = (out[item] ?? 0) + 1;
    return out;
  }, {});
export function scoreRun(directory: string, write = false) {
  const ds = loadDataset();
  const rows = readJsonl<ResponseRow>(resolve(directory, 'responses.jsonl'));
  if (new Set(rows.map((r) => r.case_id)).size !== rows.length)
    throw new Error('Duplicate response case IDs');
  const scoreRow = (row: ResponseRow): Score => {
    const input = ds.inputs.get(row.case_id),
      gold = ds.gold.get(row.case_id);
    if (!input || !gold) throw new Error('Unknown evaluation case ID');
    // A rejected response receives no credit even if the older normalizer accepts it.
    const raw = row.schema_valid && !row.error ? (row.raw_output ?? '') : '';
    return {
      case_id: row.case_id,
      ...scoreRequest(
        normalize(raw, input),
        gold,
        input,
        goldServerView(gold, input),
        row.case_id,
      ),
    };
  };
  const scores = rows.map(scoreRow),
    fields = scores.flatMap((s) => s.core_fields);
  const latencies = rows
    .map((r) => r.total_latency_ms ?? r.latency_ms)
    .filter((n): n is number => n !== null && n !== undefined)
    .sort((a, b) => a - b);
  const summary: Record<string, unknown> = {
    cases: rows.length,
    results: counts(scores.map((s) => s.result)),
    core_field_correct: fields.filter((f) => f.correct).length,
    core_field_total: fields.length,
    core_field_accuracy: fields.length
      ? fields.filter((f) => f.correct).length / fields.length
      : null,
    schema_valid: rows.filter((r) => r.schema_valid).length,
    normalizer_accepted_cases: scores.filter(
      (s) => !s.fail_reasons.includes('format_invalid'),
    ).length,
    all_core_fields_correct_cases: scores.filter((s) =>
      s.core_fields.every((f) => f.correct),
    ).length,
    critical_counts: counts(scores.flatMap((s) => s.critical)),
    pending_questions: scores.reduce((a, s) => a + s.pending.length, 0),
    false_ready: scores.filter((s) => s.critical.includes('false_ready'))
      .length,
    human_dataset_reviews: ds.reviews.length,
    independent_holdout_cases: [...ds.meta.values()].filter(
      (m) => m.split === 'holdout',
    ).length,
    by_field: Object.fromEntries(
      CORE_FIELDS.map((name) => [
        name,
        {
          correct: fields.filter((f) => f.field === name && f.correct).length,
          total: fields.filter((f) => f.field === name).length,
        },
      ]),
    ),
    case_latency_ms: latencies.length
      ? {
          median:
            (latencies[Math.floor((latencies.length - 1) / 2)] +
              latencies[Math.floor(latencies.length / 2)]) /
            2,
          p95_nearest_rank: latencies[Math.ceil(0.95 * latencies.length) - 1],
          max: latencies.at(-1),
        }
      : null,
    note: '개발 데이터의 실제 호출 결과. 정답 독립 검수·holdout 검증 전이며 운영 품질 확정 수치가 아님.',
  };
  let firstScores: Score[] = [];
  if (existsSync(resolve(directory, 'attempts.jsonl'))) {
    const attempts = readJsonl<ResponseRow>(
      resolve(directory, 'attempts.jsonl'),
    ).filter((r) => r.attempt === 1);
    if (new Set(attempts.map((r) => r.case_id)).size !== attempts.length)
      throw new Error('Duplicate first attempts');
    firstScores = attempts.map(scoreRow);
    const firstFields = firstScores.flatMap((s) => s.core_fields);
    summary.first_attempt = {
      cases: attempts.length,
      results: counts(firstScores.map((s) => s.result)),
      schema_valid: attempts.filter((r) => r.schema_valid).length,
      core_field_correct: firstFields.filter((f) => f.correct).length,
      core_field_total: firstFields.length,
      core_field_accuracy: firstFields.length
        ? firstFields.filter((f) => f.correct).length / firstFields.length
        : null,
    };
    summary.retried_cases = rows.filter((r) => (r.attempts ?? 1) > 1).length;
  }
  if (write) {
    const save = (name: string, value: unknown) =>
      writeFileSync(
        resolve(directory, name),
        JSON.stringify(value, null, 2) + '\n',
      );
    save('scores.json', scores);
    save('summary.json', summary);
    if (firstScores.length) save('first-attempt-scores.json', firstScores);
  }
  return { scores, summary, firstScores };
}
export const defaultRun = () =>
  resolve(
    ROOT,
    readFileSync(resolve(ROOT, 'evaluation/latest-run.txt'), 'utf8').trim(),
  );
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const out = process.argv[2] ? resolve(process.argv[2]) : defaultRun();
  // Historical evidence is immutable: use verify:archive to replay without writing.
  if (out.startsWith(resolve(ROOT, 'evaluation/reports')))
    throw new Error(
      'Use verify:archive for archived reports; score writes new run results only',
    );
  console.log(JSON.stringify(scoreRun(out, true).summary, null, 2));
}
