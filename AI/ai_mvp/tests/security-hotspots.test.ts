import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { maskEmails } from '../src/email-mask.js';
import { mask } from '../src/store.js';
import { checkQuestion } from '../tools/question-check.js';

test('prototype and backend email masking source copies stay identical', () => {
  const root = new URL('../../../../', import.meta.url);
  assert.deepEqual(
    readFileSync(new URL('AI/ai_mvp/src/email-mask.ts', root)),
    readFileSync(new URL('backend/src/ai/email-mask.ts', root)),
    '두 email-mask.ts 복사본을 함께 수정해야 합니다.',
  );
});

test('email scanning preserves substring masking, suffixes, multiple @ and other log masks', () => {
  for (const [input, expected] of [
    ['a+b@sub.example.com', '[EMAIL]'],
    ['연락 A_B%+x@EXAMPLE.COM 입니다', '연락 [EMAIL] 입니다'],
    ['a@b.com123', '[EMAIL]123'],
    ['a@b.c1', 'a@b.c1'],
    ['a@.com', 'a@.com'],
    ['a@..com', '[EMAIL]'],
    ['a@b@c.com', 'a@[EMAIL]'],
    ['a@b.com@c.com', '[EMAIL]@c.com'],
    ['a@b.co x@y.zz', '[EMAIL] [EMAIL]'],
    ['일반 문자열 @ 그리고 123', '일반 문자열 @ 그리고 123'],
  ])
    assert.equal(maskEmails(input), expected);
  assert.equal(
    mask('a@b.com 010-1234-5678 https://example.invalid Bearer abc'),
    '[EMAIL] [PHONE] [URL] Bearer [MASKED]',
  );
});

test('bounded numeric presence checks retain quantity and layer classification', () => {
  for (const value of ['3개', '1,000개', '1.5장', '2세트', '두개']) {
    assert.equal(
      checkQuestion(`수량은 ${value}로 할까요?`, 'quantity', ['수량']).status,
      'PENDING',
    );
  }
  for (const value of ['0.05mm', '1밀리미터', '0.1MM']) {
    assert.equal(
      checkQuestion(`레이어는 ${value}로 할까요?`, 'layer_height_mm', [
        '레이어',
      ]).status,
      'PENDING',
    );
  }
  assert.equal(
    checkQuestion('수량을 알려주세요.', 'quantity', ['수량']).status,
    'RULE_PASS',
  );
  assert.equal(
    checkQuestion('수량은 3개입니다.', 'quantity', ['수량']).status,
    'INVALID',
  );
});

test('million-character failure inputs finish in a separate process with a hard timeout', () => {
  const email = new URL('../src/email-mask.js', import.meta.url).href;
  const questions = new URL('../tools/question-check.js', import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';
    import { maskEmails } from ${JSON.stringify(email)};
    import { checkQuestion } from ${JSON.stringify(questions)};
    for (const input of ['a'.repeat(1000000), 'a@' + '1'.repeat(1000000), 'a@' + 'x.'.repeat(500000)]) assert.equal(maskEmails(input), input);
    assert.equal(maskEmails('a'.repeat(1000000) + '@b.com'), '[EMAIL]');
    for (const field of ['quantity', 'layer_height_mm']) assert.equal(checkQuestion('9'.repeat(1000000), field, []).status, 'PENDING');
    console.log('completed');
  `;
  const child = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', script],
    { encoding: 'utf8', timeout: 10000, windowsHide: true },
  );
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout.trim(), 'completed');
});
