import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { ROOT, DATASET } from '../src/assets.js';
import { scoreRun } from './score.js';
import { LEGACY_RUBRIC } from './rubric.js';
import type { Score } from './eval-types.js';
import type { Extraction, Item } from '../src/contracts.js';
import { parseExtraction } from '../src/validation.js';
import { verifyReportMetrics } from './report-metrics.js';

const canonicalLfHash = (path: string): string =>
  createHash('sha256')
    .update(readFileSync(path, 'utf8').replaceAll('\r\n', '\n'))
    .digest('hex');

const provenance = JSON.parse(
  readFileSync(resolve(ROOT, 'evaluation/provenance.json'), 'utf8'),
) as { datasetCanonicalLfSha256: Record<string, string> };
for (const [name, expected] of Object.entries(
  provenance.datasetCanonicalLfSha256,
))
  assert.equal(
    canonicalLfHash(resolve(DATASET, name)),
    expected,
    `Dataset changed: ${name}`,
  );
for (const name of ['baseline', 'final-r5']) {
  const directory = resolve(ROOT, 'evaluation/reports/2026-10-20', name);
  const actual = scoreRun(directory, false, LEGACY_RUBRIC);
  const expectedScores = JSON.parse(
    readFileSync(resolve(directory, 'scores.json'), 'utf8'),
  ) as Score[];
  assert.deepEqual(
    actual.scores,
    expectedScores,
    `${name}: case-by-case rubric parity`,
  );
  const expectedSummary = JSON.parse(
    readFileSync(resolve(directory, 'summary.json'), 'utf8'),
  ) as Record<string, unknown>;
  for (const [key, value] of Object.entries(expectedSummary))
    if (key !== 'note')
      assert.deepEqual(actual.summary[key], value, `${name}: summary.${key}`);
  if (name === 'final-r5')
    assert.deepEqual(
      actual.firstScores,
      JSON.parse(
        readFileSync(resolve(directory, 'first-attempt-scores.json'), 'utf8'),
      ),
    );
  console.log(
    JSON.stringify({
      archive: name,
      cases: actual.scores.length,
      identicalScores: true,
      newModelCalls: 0,
    }),
  );
}

verifyReportMetrics();
const followup = resolve(ROOT, 'evaluation/reports/2026-10-20/followup');
const followupProvenance = JSON.parse(
  readFileSync(resolve(followup, 'provenance.json'), 'utf8'),
) as { exportedFilesCanonicalLfSha256: Record<string, string> };
for (const [name, expected] of Object.entries(
  followupProvenance.exportedFilesCanonicalLfSha256,
)) {
  assert.equal(
    canonicalLfHash(resolve(followup, name)),
    expected,
    `Followup evidence changed: ${name}`,
  );
}
const evidence = JSON.parse(
  readFileSync(resolve(followup, 'evidence.json'), 'utf8'),
) as {
  calls: {
    round: number;
    attempt_no: number;
    input_text: string;
    raw_output: string;
    schema_valid: number;
  }[];
  finalState: {
    items: Item[];
    questions: unknown[];
    clarificationRounds: number;
  };
  newModelCallsDuringExport: number;
};
assert.equal(evidence.newModelCallsDuringExport, 0);
assert.equal(evidence.calls.length, 2);
assert.deepEqual(
  evidence.calls.map((call) => [
    call.round,
    call.attempt_no,
    call.schema_valid,
  ]),
  [
    [0, 1, 1],
    [1, 1, 1],
  ],
);
const [first, second]: Extraction[] = evidence.calls.map((call) =>
  parseExtraction(call.raw_output),
);
assert.equal(first.items[0].material, 'STD_GREY');
assert.equal(first.items[0].quantity, null);
assert.ok(
  first.clarification_questions.some((q) => q.fields.includes('quantity')),
);
assert.equal(second.items[0].material, 'STD_GREY');
assert.equal(second.items[0].quantity, 5);
assert.equal(second.clarification_questions.length, 0);
assert.equal(evidence.finalState.items[0].materialCode, 'STD_GREY');
assert.equal(evidence.finalState.items[0].quantity, 5);
assert.equal(evidence.finalState.questions.length, 0);
assert.equal(evidence.finalState.clarificationRounds, 1);
console.log(
  JSON.stringify({
    reportMetricsMatch: true,
    historicalFollowupCalls: 2,
    historicalFollowupScenarioVerified: true,
    newModelCalls: 0,
  }),
);
