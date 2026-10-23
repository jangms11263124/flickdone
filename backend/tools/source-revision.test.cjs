const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sourceRevision } = require('./source-revision.cjs');

test('revision metadata accepts full SHA values and never needs PATH or Git', () => {
  assert.equal(
    sourceRevision({ CI_COMMIT_SHA: 'A'.repeat(40), PATH: '' }),
    'a'.repeat(40),
  );
  assert.equal(
    sourceRevision({ AI_INTAKE_SOURCE_REVISION: 'b'.repeat(64) }),
    'b'.repeat(64),
  );
  assert.equal(
    sourceRevision({
      CI_COMMIT_SHA: 'a'.repeat(40),
      AI_INTAKE_SOURCE_REVISION: 'b'.repeat(40),
    }),
    'a'.repeat(40),
  );
  for (const value of [
    undefined,
    '',
    'short',
    '../git',
    'git rev-parse HEAD',
    'a'.repeat(41),
    'a'.repeat(40) + '\n',
    '$(command)',
    'a'.repeat(1000000),
  ]) {
    assert.equal(sourceRevision({ CI_COMMIT_SHA: value }), 'unknown');
  }
  assert.equal(sourceRevision({}), 'unknown');
});

test('empty CI SHA uses the local fallback while nonempty invalid CI SHA stays unknown', () => {
  const localSha = 'b'.repeat(40);
  assert.equal(
    sourceRevision({ CI_COMMIT_SHA: '', AI_INTAKE_SOURCE_REVISION: localSha }),
    localSha,
  );
  assert.equal(
    sourceRevision({ CI_COMMIT_SHA: '', AI_INTAKE_SOURCE_REVISION: '' }),
    'unknown',
  );
  assert.equal(
    sourceRevision({
      CI_COMMIT_SHA: 'invalid',
      AI_INTAKE_SOURCE_REVISION: localSha,
    }),
    'unknown',
  );
});
