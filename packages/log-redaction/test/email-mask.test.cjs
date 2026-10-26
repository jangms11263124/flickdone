const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { maskEmails } = require('@orinu/log-redaction');

test('CommonJS and ESM consumers load the same masking function', async () => {
  const esm = await import('@orinu/log-redaction');
  assert.equal(esm.maskEmails, maskEmails);
  assert.equal(maskEmails('A+b@example.com and x@y.co'), '[EMAIL] and [EMAIL]');
});

test('substring masking retains malformed-address boundaries and suffixes', () => {
  for (const [input, expected] of [
    ['', ''],
    ['일반 문자열', '일반 문자열'],
    ['a@.com', 'a@.com'],
    ['a@b.c1', 'a@b.c1'],
    ['a@b.com123', '[EMAIL]123'],
    ['a@b@c.com', 'a@[EMAIL]'],
    ['a@b.com@c.com', '[EMAIL]@c.com'],
  ]) {
    assert.equal(maskEmails(input), expected);
  }
});

test('million-character adversarial inputs complete within a hard process timeout', () => {
  const script = `
    const assert = require('node:assert/strict');
    const { maskEmails } = require('@orinu/log-redaction');
    for (const text of ['a'.repeat(1000000), 'a@' + '1'.repeat(1000000), 'a@' + 'x.'.repeat(500000)]) assert.equal(maskEmails(text), text);
    assert.equal(maskEmails('a'.repeat(1000000) + '@b.com'), '[EMAIL]');
  `;
  const child = spawnSync(process.execPath, ['-e', script], {
    cwd: __dirname,
    encoding: 'utf8',
    timeout: 10000,
    windowsHide: true,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
});
