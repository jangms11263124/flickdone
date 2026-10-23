import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT, policy } from '../src/assets.js';
import { scoreRun } from '../tools/score.js';
import { normalize, goldServerView } from '../tools/normalize.js';
import {
  CURRENT_RUBRIC,
  LEGACY_RUBRIC,
  scoreRequest,
} from '../tools/rubric.js';
import { loadDataset } from '../tools/dataset.js';
import { QwenProvider } from '../src/model.js';
import { IntakeService } from '../src/service.js';
import { Store } from '../src/store.js';
import { FakeProvider, files, extraction, rawItem } from './helpers.js';

for (const [quantityQuestion, materialQuestion, expected] of [
  ['수량은 3개입니다.', null, 'INVALID'],
  ['수량은?', null, 'MISSED'],
  ['수량은 몇 개인가요?', '재질은?', 'PENDING'],
  ['수량은 몇 개인가요?', '재질을 알려주세요.', 'RULE_PASS'],
] as const) {
  test(`combined required-question status preserves precedence: ${expected}`, () => {
    const dataset = loadDataset();
    const [key, original] = [...dataset.gold][0]!;
    const input = dataset.inputs.get(key)!;
    const line = original.lines[0]!;
    const gold = {
      ...original,
      lines: [line],
      questions: [
        {
          targets: [
            [line.label, 'quantity'],
            [line.label, 'material'],
          ] as [string, 'quantity' | 'material'][],
        },
      ],
    };
    const payload = goldServerView(gold, input);
    payload.questions = [
      {
        line_refs: [line.label],
        file_refs: [],
        fields: ['quantity'],
        question: quantityQuestion,
      },
    ];
    if (materialQuestion !== null)
      payload.questions.push({
        line_refs: [line.label],
        file_refs: [],
        fields: ['material'],
        question: materialQuestion,
      });
    const score = scoreRequest(
      payload,
      gold,
      input,
      goldServerView(gold, input),
      key,
      CURRENT_RUBRIC,
    );
    assert.equal(score.questions[0]?.status, expected);
    assert.equal(score.questions[0]?.review, null);
    if (expected === 'INVALID')
      assert.ok(score.critical.includes('question_invalid_assertion'));
  });
}

test('evaluation rejects unsafe quantities instead of scoring rounded int64 values', () => {
  const input = [...loadDataset().inputs.values()][0]!;
  const fileRef = input.files[0]!.file_ref;
  const raw = (quantity: number) =>
    JSON.stringify(extraction([rawItem({ file_ref: fileRef, quantity })]));
  const safe = normalize(raw(Number.MAX_SAFE_INTEGER), input);
  assert.deepEqual(safe.validation_errors, []);
  assert.equal(safe.items[0]?.quantity, Number.MAX_SAFE_INTEGER);
  for (const literal of [
    '9007199254740992',
    '9007199254740993',
    '9223372036854775807',
    '9223372036854775808',
  ]) {
    const text = raw(1).replace('"quantity":1', '"quantity":' + literal);
    const result = normalize(text, input);
    assert.equal(result.order_info, 'REJECTED');
    assert.deepEqual(result.validation_errors, ['invalid_response']);
    assert.deepEqual(result.items, []);
  }
});

for (const name of ['baseline', 'final-r5']) {
  test(`TypeScript rubric reproduces every archived ${name} case`, () => {
    const directory = resolve(ROOT, 'evaluation/reports/2026-10-20', name);
    assert.deepEqual(
      scoreRun(directory, false, LEGACY_RUBRIC).scores,
      JSON.parse(readFileSync(resolve(directory, 'scores.json'), 'utf8')),
    );
  });
}
test('invalid model output retains all gold fields in the scoring denominator', () => {
  const ds = loadDataset();
  const [id, gold] = [...ds.gold].find(([, g]) => g.lines.length > 1)!;
  const input = ds.inputs.get(id)!;
  const score = scoreRequest(
    normalize('{bad', input),
    gold,
    input,
    goldServerView(gold, input),
    id,
  );
  assert.equal(score.result, 'FAIL');
  assert.equal(score.core_fields.length, gold.lines.length * 4);
  assert.equal(score.core_fields.filter((f) => f.correct).length, 0);
});
test('Qwen input is assembled from customer context only and configured via environment', async (t) => {
  const previous = {
    url: process.env.QWEN_BASE_URL,
    key: process.env.QWEN_API_KEY,
  };
  t.after(() => {
    for (const [name, value] of [
      ['QWEN_BASE_URL', previous.url],
      ['QWEN_API_KEY', previous.key],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  process.env.QWEN_BASE_URL = '';
  process.env.QWEN_API_KEY = '';
  assert.throws(
    () => new QwenProvider(true),
    (error) =>
      error instanceof Error &&
      'code' in error &&
      error.code === 'MODEL_NOT_CONFIGURED',
  );
  process.env.QWEN_BASE_URL = 'https://example.invalid/v1';
  process.env.QWEN_API_KEY = 'test-only-placeholder';
  let payload:
    | { messages: { content: string }[]; response_format: { type: string } }
    | undefined;
  t.mock.method(
    globalThis,
    'fetch',
    async (_input: unknown, init: RequestInit) => {
      assert.ok(typeof init.body === 'string');
      payload = JSON.parse(init.body) as typeof payload;
      return new Response(
        JSON.stringify({
          model: 'test-double',
          choices: [
            {
              finish_reason: 'stop',
              message: { content: JSON.stringify(extraction()) },
            },
          ],
        }),
        { status: 200 },
      );
    },
  );
  const store = new Store(':memory:');
  t.after(() => store.close());
  const draft = new IntakeService(store, new FakeProvider()).create(
    [files[0]],
    '2026-10-20T01:00:00Z',
  );
  await new QwenProvider(true, 1).extract(
    { draft, text: '회색 3개', policy },
    0,
  );
  assert.ok(payload);
  assert.equal(payload.response_format.type, 'json_schema');
  const context = JSON.parse(payload.messages[1].content) as Record<
    string,
    unknown
  >;
  assert.equal(context.customer_message, '회색 3개');
  for (const forbidden of [
    'gold',
    'meta',
    'rationale',
    'reviews',
    'must_mention_any',
  ])
    assert.equal(forbidden in context, false);
});
