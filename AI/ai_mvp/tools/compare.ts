import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { ROOT } from '../src/assets.js';
import { defaultRun } from './score.js';
import type { Score } from './eval-types.js';

const baseline = resolve(ROOT, 'evaluation/reports/2026-10-20/baseline');
const out = process.argv[2] ? resolve(process.argv[2]) : defaultRun();
if (out.startsWith(resolve(ROOT, 'evaluation/reports')))
  throw new Error('Historical reports are immutable');
const load = <T>(dir: string, name: string): T =>
  JSON.parse(readFileSync(resolve(dir, name), 'utf8')) as T;
const before = load<Score[]>(baseline, 'scores.json'),
  after = load<Score[]>(out, 'scores.json');
assert.deepEqual(
  before.map((s) => s.case_id).sort(),
  after.map((s) => s.case_id).sort(),
  '전체 동일 사례만 비교할 수 있습니다.',
);
const manifest = load<{ status: string; sourcesUnchanged: boolean }>(
  out,
  'manifest.json',
);
assert.equal(manifest.status, 'COMPLETED');
assert.equal(manifest.sourcesUnchanged, true);
const transitions = after.flatMap((s) => {
  const old = before.find((b) => b.case_id === s.case_id)!;
  return old.result !== 'PASS' || s.result !== 'PASS'
    ? [
        {
          case_id: s.case_id,
          before: old.result,
          after: s.result,
          before_wrong_fields: old.core_fields
            .filter((f) => !f.correct)
            .map((f) => f.field),
          after_wrong_fields: s.core_fields
            .filter((f) => !f.correct)
            .map((f) => f.field),
          remaining_fail_reasons: s.fail_reasons,
          pending: s.pending,
        },
      ]
    : [];
});
const comparison = {
  baseline_run: 'historical-baseline',
  final_run: out.split(/[\\/]/).at(-1),
  same_case_ids: true,
  before: load(baseline, 'summary.json'),
  after: load(out, 'summary.json'),
  case_transitions: transitions,
  note: '관찰된 개발 사례의 개선이며 독립 holdout 성능 향상으로 해석하지 않음.',
};
writeFileSync(
  resolve(out, 'comparison.json'),
  JSON.stringify(comparison, null, 2) + '\n',
);
console.log(
  JSON.stringify({ transitions: transitions.length, same_case_ids: true }),
);
