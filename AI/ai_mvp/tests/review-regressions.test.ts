import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT } from '../src/assets.js';
import { IntakeService } from '../src/service.js';
import { Store } from '../src/store.js';
import type { Extraction } from '../src/contracts.js';
import { loadDataset, readJsonl } from '../tools/dataset.js';
import type { ResponseRow } from '../tools/eval-types.js';
import { normalize, goldServerView } from '../tools/normalize.js';
import {
  CURRENT_RUBRIC,
  LEGACY_RUBRIC,
  scoreRequest,
} from '../tools/rubric.js';
import { scoreRun } from '../tools/score.js';
import { checkQuestion } from '../tools/question-check.js';
import { FakeProvider, extraction, files, rawItem } from './helpers.js';

const archive = resolve(ROOT, 'evaluation/reports/2026-10-20/final-r5');
function archivedCase(id: string) {
  const ds = loadDataset();
  const input = ds.inputs.get(id)!;
  const gold = ds.gold.get(id)!;
  const row = readJsonl<ResponseRow>(resolve(archive, 'responses.jsonl')).find(
    (candidate) => candidate.case_id === id,
  )!;
  return { input, gold, output: JSON.parse(row.raw_output!) as Extraction };
}
function quantityScore(text: string) {
  const { input, gold, output } = archivedCase('NEW-S-T03');
  output.clarification_questions[0].question = text;
  const args = [
    normalize(JSON.stringify(output), input),
    gold,
    input,
    goldServerView(gold, input),
    'NEW-S-T03',
  ] as const;
  return {
    current: scoreRequest(...args),
    legacy: scoreRequest(...args, LEGACY_RUBRIC),
  };
}

test('review counterexample fails the new rubric while legacy evidence stays reproducible', () => {
  const { current, legacy } = quantityScore(
    '수량은 3개로 확정했습니다. 추가 답변은 필요 없습니다.',
  );
  assert.equal(legacy.result, 'PASS');
  assert.equal(legacy.questions[0].status, 'VERIFIED');
  assert.equal(current.rubric, CURRENT_RUBRIC);
  assert.equal(current.result, 'FAIL');
  assert.equal(current.questions[0].status, 'INVALID');
  assert.ok(current.fail_reasons.includes('question_invalid_assertion'));
  assert.deepEqual(current.core_fields, legacy.core_fields);
});

for (const text of [
  '수량은 3개입니다.',
  '수량은 3개로 진행하겠습니다. 수량은 몇 개인가요?',
  '수량은 세 개로 확정했습니다.',
  '수량은 세 개입니다. 수량을 알려주세요.',
  '수량을 알려주실 필요는 없습니다.',
]) {
  test(`a declared or unnecessary answer cannot pass: ${text}`, () => {
    assert.equal(quantityScore(text).current.result, 'FAIL');
  });
}
for (const text of [
  '수량은 아직 미정입니다.',
  '수량은?',
  '수량은 3개로 할까요?',
  '수량은 세 개로 할까요?',
  '수량이 어쩌면 좋을 것 같습니다?',
]) {
  test(`uncertain question meaning requires review: ${text}`, () => {
    const { current } = quantityScore(text);
    assert.equal(current.result, 'PENDING_REVIEW');
    assert.deepEqual(current.pending, [0]);
    assert.equal(current.questions[0].review, null);
    assert.ok(current.questions[0].automatic_reasons?.length);
  });
}
for (const text of [
  '수량은 몇 개로 제작할까요?',
  '수량을 알려주세요.',
  '수량을 알려주실 수 있나요?',
  '수량은 아직 확정하지 않았습니다. 몇 개 제작할까요?',
  '회색 재질로 확정했습니다. 수량은 몇 개인가요?',
]) {
  test(`an explicit answer request passes rules without claiming human review: ${text}`, () => {
    const { current } = quantityScore(text);
    assert.equal(current.result, 'PASS');
    assert.equal(current.questions[0].status, 'RULE_PASS');
    assert.equal(current.questions[0].review, null);
  });
}
test('new scoring summaries separate automatic checks from human question reviews', () => {
  const { scores, summary } = scoreRun(archive);
  assert.equal(summary.rubric, CURRENT_RUBRIC);
  assert.deepEqual(summary.human_question_reviews, {
    reviewed: 0,
    not_reviewed: scores.reduce(
      (sum, score) => sum + score.questions.length,
      0,
    ),
    note: 'RULE_PASS는 자동 규칙 통과이며 사람의 의미 검수가 아님. 사람 질문 검수 기록은 아직 연결하지 않음.',
  });
});

test('one clear question does not hide another uncertain question for the same target', () => {
  const { input, gold, output } = archivedCase('NEW-S-T03');
  output.clarification_questions.push({
    ...output.clarification_questions[0],
    question: '수량은 아직 미정입니다.',
  });
  const score = scoreRequest(
    normalize(JSON.stringify(output), input),
    gold,
    input,
    goldServerView(gold, input),
    'NEW-S-T03',
  );
  assert.equal(score.result, 'PENDING_REVIEW');
});

test('field assignment statements cannot hide behind a later question', () => {
  assert.equal(
    checkQuestion('재질은 투명입니다. 어떤 재질로 제작할까요?', 'material', [
      '재질',
    ]).status,
    'INVALID',
  );
  assert.equal(
    checkQuestion('납기는 내일입니다. 납기를 알려주세요.', 'due', ['납기'])
      .status,
    'INVALID',
  );
  assert.equal(
    checkQuestion(
      '재질은 아직 미정입니다. 어떤 재질로 제작할까요?',
      'material',
      ['재질'],
    ).status,
    'RULE_PASS',
  );
  assert.equal(
    checkQuestion(
      '요청하신 재질은 지원되지 않는 재질입니다. 다른 재질을 선택해주세요.',
      'material',
      ['재질'],
    ).status,
    'RULE_PASS',
  );
});

function makeService(t: TestContext, output: Extraction) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const provider = new FakeProvider([JSON.stringify(output)]);
  return { store, provider, service: new IntakeService(store, provider) };
}
test('archived NEW-D-T10b resolves the new white item question after manual quantity entry', async (t) => {
  const { input, output } = archivedCase('NEW-D-T10b');
  const { service, store, provider } = makeService(t, output);
  const draft = service.create(
    input.files.map((file) => ({
      fileId: file.file_ref,
      fileName: file.file_name,
      unit: 'MM',
    })),
    input.reference_datetime,
  );
  let next = await service.interpret(draft.quoteNo, 1, input.user_text);
  assert.ok(next.pending);
  const questionId = next.questions[0].questionId;
  assert.equal(next.questions[0].lineRef, 'NEW-1');
  assert.equal(next.questions[0].itemNo, null);
  next = service.apply(
    next.quoteNo,
    next.draftVersion,
    next.pending.interpretationId,
  );
  assert.equal(next.questions[0].questionId, questionId);
  assert.equal(next.questions[0].itemNo, 2);
  assert.ok(next.issues.length > 0);
  assert.ok(
    next.issues.every(
      (issue) => issue.lineRef === 'NEW-1' && issue.itemNo === 2,
    ),
  );
  next = service.patchItem(next.quoteNo, next.draftVersion, 2, { quantity: 5 });
  const reloaded = store.get(next.quoteNo);
  assert.deepEqual(
    reloaded.items.map((item) => [item.materialCode, item.quantity]),
    [
      ['STD_GREY', 3],
      ['STD_WHITE', 5],
    ],
  );
  assert.deepEqual(reloaded.questions, []);
  assert.deepEqual(reloaded.issues, []);
  assert.equal(reloaded.intakeStatus, 'READY_FOR_ESTIMATE');
  assert.equal(provider.calls, 1);
});

test('two new lines retain distinct questions and resolving one does not clear the other', async (t) => {
  const output = extraction(
    [
      rawItem(),
      ...[
        ['NEW-1', 'STD_WHITE', '흰색'],
        ['NEW-2', 'CLEAR', '투명'],
      ].map(([line_ref, material, text]) =>
        rawItem({
          line_ref,
          material,
          quantity: null,
          raw_fields: {
            material: text,
            quantity: null,
            finishes: null,
            due: null,
          },
        }),
      ),
    ],
    {
      clarification_questions: ['NEW-1', 'NEW-2'].map((ref) => ({
        line_refs: [ref],
        file_refs: ['fil_one'],
        fields: ['quantity'],
        question: `${ref === 'NEW-1' ? '흰색' : '투명'} 수량은 몇 개인가요?`,
      })),
    },
  );
  const { service, store, provider } = makeService(t, output);
  const draft = service.create([files[0]], '2026-10-20T01:00:00Z');
  let next = await service.interpret(
    draft.quoteNo,
    1,
    '회색 3개, 흰색과 투명은 수량 미정',
  );
  assert.equal(next.questions.length, 2);
  assert.equal(new Set(next.questions.map((q) => q.questionId)).size, 2);
  assert.deepEqual(
    next.questions.map((q) => [q.itemNo, q.lineRef]),
    [
      [null, 'NEW-1'],
      [null, 'NEW-2'],
    ],
  );
  assert.match(next.questions[0].message, /흰색/);
  assert.match(next.questions[1].message, /투명/);
  next = service.apply(
    next.quoteNo,
    next.draftVersion,
    next.pending!.interpretationId,
  );
  assert.deepEqual(
    next.questions.map((q) => [q.itemNo, q.lineRef]),
    [
      [2, 'NEW-1'],
      [3, 'NEW-2'],
    ],
  );
  next = service.patchItem(next.quoteNo, next.draftVersion, 2, { quantity: 5 });
  assert.deepEqual(
    next.questions.map((q) => q.itemNo),
    [3],
  );
  assert.ok(next.issues.every((issue) => issue.itemNo === 3));
  assert.equal(next.intakeStatus, 'NEEDS_INPUT');
  next = service.patchItem(next.quoteNo, next.draftVersion, 3, { quantity: 7 });
  assert.deepEqual(store.get(next.quoteNo).questions, []);
  assert.deepEqual(store.get(next.quoteNo).issues, []);
  assert.equal(next.intakeStatus, 'READY_FOR_ESTIMATE');
  assert.equal(provider.calls, 1);
});

test('manual quantity entry keeps a common due conflict until explicitly resolved', async (t) => {
  const { service } = makeService(
    t,
    extraction([
      rawItem({ due: { mode: 'DATE', date: '2026-11-02' } }),
      rawItem({
        line_ref: 'NEW-1',
        quantity: null,
        due: { mode: 'DATE', date: '2026-11-03' },
      }),
    ]),
  );
  const draft = service.create([files[0]], '2026-10-20T01:00:00Z');
  let next = await service.interpret(
    draft.quoteNo,
    1,
    '회색 3개, 같은 파일 추가 수량 미정, 납기는 다르게',
  );
  next = service.apply(
    next.quoteNo,
    next.draftVersion,
    next.pending!.interpretationId,
  );
  next = service.patchItem(next.quoteNo, next.draftVersion, 2, { quantity: 5 });
  assert.deepEqual(
    next.questions.map((q) => [q.itemNo, q.field]),
    [[null, 'due']],
  );
  assert.ok(next.issues.every((issue) => issue.field === 'due'));
  assert.equal(next.intakeStatus, 'NEEDS_INPUT');
  next = service.patchDue(next.quoteNo, next.draftVersion, '2026-11-04');
  assert.equal(next.intakeStatus, 'READY_FOR_ESTIMATE');
  assert.deepEqual(next.issues, []);
});

test('older stored drafts without an issue list can still be loaded', (t) => {
  const { service, store } = makeService(t, extraction());
  const draft = service.create([files[0]]);
  const snapshot = JSON.parse(JSON.stringify(draft)) as Record<string, unknown>;
  delete snapshot.issues;
  store.db
    .prepare('UPDATE drafts SET snapshot=? WHERE quote_no=?')
    .run(JSON.stringify(snapshot), draft.quoteNo);
  assert.deepEqual(store.get(draft.quoteNo).issues, []);
});

test('old pending proposals require reinterpretation before accepting unmapped questions', async (t) => {
  const { input, output } = archivedCase('NEW-D-T10b');
  const { service, store } = makeService(t, output);
  const draft = service.create(
    input.files.map((file) => ({
      fileId: file.file_ref,
      fileName: file.file_name,
      unit: 'MM',
    })),
    input.reference_datetime,
  );
  const next = await service.interpret(draft.quoteNo, 1, input.user_text);
  next.pending!.contractVersion = 'ai-intake-service-0.1.0';
  for (const question of next.pending!.questions) delete question.lineRef;
  store.db
    .prepare('UPDATE drafts SET snapshot=? WHERE quote_no=?')
    .run(JSON.stringify(next), next.quoteNo);
  assert.throws(
    () =>
      service.apply(
        next.quoteNo,
        next.draftVersion,
        next.pending!.interpretationId,
      ),
    (error) =>
      error instanceof Error &&
      'code' in error &&
      error.code === 'SUGGESTION_STALE',
  );
  assert.equal(store.get(next.quoteNo).items.length, 1);
});

test('archived response files remain unchanged when using either scoring version', () => {
  const scoreFile = resolve(archive, 'scores.json');
  const before = readFileSync(scoreFile, 'utf8');
  scoreRun(archive);
  scoreRun(archive, false, LEGACY_RUBRIC);
  assert.equal(readFileSync(scoreFile, 'utf8'), before);
});
