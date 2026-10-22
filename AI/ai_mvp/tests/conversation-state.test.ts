import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { IntakeService } from '../src/service.js';
import { Store } from '../src/store.js';
import type { Draft, Extraction } from '../src/contracts.js';
import { FakeProvider, extraction, files, rawItem } from './helpers.js';

function setup(t: TestContext, outputs: Extraction[]) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const provider = new FakeProvider(
    outputs.map((value) => JSON.stringify(value)),
  );
  return { service: new IntakeService(store, provider), store, provider };
}

function accept(service: IntakeService, draft: Draft): Draft {
  assert.ok(draft.pending);
  return service.apply(
    draft.quoteNo,
    draft.draftVersion,
    draft.pending.interpretationId,
  );
}

const fileless = (quantity: number) =>
  rawItem({
    line_ref: 'NEW-1',
    file_ref: null,
    quantity,
    raw_fields: {
      material: '회색',
      quantity: `${quantity}개`,
      finishes: null,
      due: null,
    },
  });

test('MR15 P1: correcting a fileless line updates one candidate and binds the corrected quantity', async (t) => {
  const { service, store, provider } = setup(t, [
    extraction([fileless(2)]),
    extraction([fileless(5)]),
  ]);
  let draft = service.create([]);
  draft = accept(
    service,
    await service.interpret(
      draft.quoteNo,
      draft.draftVersion,
      '파일은 나중에 올릴게요. 회색 2개 부탁해요.',
    ),
  );
  const candidateId = draft.unboundCandidates[0].candidateId;
  draft = accept(
    service,
    await service.interpret(
      draft.quoteNo,
      draft.draftVersion,
      '아니, 방금 말한 수량은 5개로 바꿔주세요.',
    ),
  );
  const reloaded = store.get(draft.quoteNo);
  assert.equal(reloaded.unboundCandidates.length, 1);
  assert.equal(reloaded.unboundCandidates[0].candidateId, candidateId);
  assert.deepEqual(reloaded.unboundCandidates[0].fields, {
    materialCode: 'STD_GREY',
    quantity: 5,
  });
  assert.ok(reloaded.questions.every((q) => q.candidateId === candidateId));
  draft = service.bindCandidate(
    draft.quoteNo,
    draft.draftVersion,
    candidateId,
    files[0],
  );
  assert.equal(draft.items[0].quantity, 5);
  assert.equal(draft.unboundCandidates.length, 0);
  assert.equal(draft.intakeStatus, 'READY_FOR_ESTIMATE');
  assert.equal(provider.calls, 2);
});

test('MR15 P1: accepting thanks retains an unresolved conflict until a valid choice is selected', async (t) => {
  const { service, store, provider } = setup(t, [
    extraction([
      rawItem({
        material: 'CLEAR',
        quantity: null,
        raw_fields: {
          material: '투명',
          quantity: null,
          finishes: null,
          due: null,
        },
      }),
    ]),
    extraction([], { intent: 'NON_ORDER' }),
  ]);
  let draft = service.create([files[0]]);
  draft = service.patchItem(draft.quoteNo, draft.draftVersion, 1, {
    materialCode: 'STD_GREY',
    quantity: 3,
    finishCodes: ['PAINTING'],
  });
  draft = accept(
    service,
    await service.interpret(
      draft.quoteNo,
      draft.draftVersion,
      '재질만 투명으로 바꿔 주세요.',
    ),
  );
  const conflict = structuredClone(draft.conflicts[0]);
  const questions = structuredClone(draft.questions);
  const issues = structuredClone(draft.issues);
  assert.ok(questions.length > 0);
  draft = await service.interpret(
    draft.quoteNo,
    draft.draftVersion,
    '감사합니다.',
  );
  assert.deepEqual(draft.pending!.conflicts, [conflict]);
  draft = accept(service, draft);
  const reloaded = store.get(draft.quoteNo);
  assert.deepEqual(reloaded.conflicts, [conflict]);
  assert.deepEqual(reloaded.questions, questions);
  assert.deepEqual(reloaded.issues, issues);
  assert.equal(reloaded.intakeStatus, 'NEEDS_INPUT');
  assert.equal(reloaded.items[0].materialCode, 'STD_GREY');
  assert.deepEqual(reloaded.items[0].finishCodes, ['PAINTING']);
  draft = service.resolveConflict(
    draft.quoteNo,
    draft.draftVersion,
    conflict.conflictId,
    'USE_REQUESTED_MATERIAL',
  );
  assert.equal(draft.items[0].materialCode, 'CLEAR');
  assert.deepEqual(draft.items[0].finishCodes, []);
  assert.deepEqual(draft.conflicts, []);
  assert.deepEqual(draft.questions, []);
  assert.equal(draft.intakeStatus, 'READY_FOR_ESTIMATE');
  assert.equal(provider.calls, 2);
});

test('MR15 P2: binding a candidate to an existing empty item clears its filled-value missing questions', async (t) => {
  const { service, store, provider } = setup(t, [
    extraction([
      rawItem({
        material: null,
        quantity: null,
        raw_fields: {
          material: null,
          quantity: null,
          finishes: null,
          due: null,
        },
      }),
      fileless(2),
    ]),
  ]);
  let draft = service.create([files[0]]);
  draft = accept(
    service,
    await service.interpret(
      draft.quoteNo,
      draft.draftVersion,
      '아직 파일 연결은 모르겠고 회색 2개 부탁해요.',
    ),
  );
  assert.deepEqual(
    draft.questions.filter((q) => q.itemNo === 1).map((q) => q.field),
    ['material', 'quantity'],
  );
  draft = service.bindCandidate(
    draft.quoteNo,
    draft.draftVersion,
    draft.unboundCandidates[0].candidateId,
    files[0],
    1,
  );
  const reloaded = store.get(draft.quoteNo);
  assert.equal(reloaded.items[0].materialCode, 'STD_GREY');
  assert.equal(reloaded.items[0].quantity, 2);
  assert.deepEqual(reloaded.questions, []);
  assert.deepEqual(reloaded.issues, []);
  assert.equal(reloaded.intakeStatus, 'READY_FOR_ESTIMATE');
  assert.equal(provider.calls, 1);
});

test('a quantity-only correction keeps the same candidate material and replaces its old quantity evidence', async (t) => {
  const { service } = setup(t, [
    extraction([fileless(2)]),
    extraction([
      rawItem({
        ...fileless(5),
        material: null,
        raw_fields: {
          material: null,
          quantity: '5개',
          finishes: null,
          due: null,
        },
      }),
    ]),
  ]);
  let draft = service.create([]);
  draft = accept(
    service,
    await service.interpret(draft.quoteNo, draft.draftVersion, '회색 2개'),
  );
  const id = draft.unboundCandidates[0].candidateId;
  draft = accept(
    service,
    await service.interpret(draft.quoteNo, draft.draftVersion, '아니, 5개'),
  );
  assert.equal(draft.unboundCandidates.length, 1);
  const candidate = draft.unboundCandidates[0];
  assert.equal(candidate.candidateId, id);
  assert.deepEqual(candidate.fields, { materialCode: 'STD_GREY', quantity: 5 });
  assert.deepEqual(
    candidate.evidence.map((entry) => [entry.field, entry.quote]),
    [
      ['material', '회색'],
      ['quantity', '5개'],
    ],
  );
  assert.deepEqual(
    candidate.questions.map((question) => question.field),
    ['item'],
  );
});

test('correcting one unbound line preserves a separate line and never attaches either to a file', async (t) => {
  const second = rawItem({
    ...fileless(4),
    line_ref: 'NEW-2',
    material: 'STD_WHITE',
    raw_fields: {
      material: '흰색',
      quantity: '4개',
      finishes: null,
      due: null,
    },
  });
  const { service, store } = setup(t, [
    extraction([fileless(2), second]),
    extraction([fileless(5)]),
  ]);
  let draft = service.create(files);
  draft = accept(
    service,
    await service.interpret(
      draft.quoteNo,
      draft.draftVersion,
      '회색 2개와 흰색 4개, 파일은 나중에',
    ),
  );
  const ids = draft.unboundCandidates.map((candidate) => candidate.candidateId);
  draft = accept(
    service,
    await service.interpret(
      draft.quoteNo,
      draft.draftVersion,
      '회색 수량만 5개로',
    ),
  );
  const reloaded = store.get(draft.quoteNo);
  assert.equal(reloaded.unboundCandidates.length, 2);
  assert.deepEqual(
    reloaded.unboundCandidates.find(
      (candidate) => candidate.candidateId === ids[0],
    )?.fields,
    { materialCode: 'STD_GREY', quantity: 5 },
  );
  assert.deepEqual(
    reloaded.unboundCandidates.find(
      (candidate) => candidate.candidateId === ids[1],
    )?.fields,
    { materialCode: 'STD_WHITE', quantity: 4 },
  );
  assert.ok(
    reloaded.items.every(
      (item) => item.materialCode === null && item.quantity === null,
    ),
  );
  assert.equal(reloaded.intakeStatus, 'NEEDS_INPUT');
});

test('an unrelated quantity update also preserves a material conflict until customer resolution', async (t) => {
  const { service } = setup(t, [
    extraction([
      rawItem({
        material: 'CLEAR',
        quantity: null,
        raw_fields: {
          material: '투명',
          quantity: null,
          finishes: null,
          due: null,
        },
      }),
    ]),
    extraction([
      rawItem({
        material: null,
        quantity: 5,
        raw_fields: {
          material: null,
          quantity: '5개',
          finishes: null,
          due: null,
        },
      }),
    ]),
  ]);
  let draft = service.create([files[0]]);
  draft = service.patchItem(draft.quoteNo, draft.draftVersion, 1, {
    materialCode: 'STD_GREY',
    quantity: 3,
    finishCodes: ['PAINTING'],
  });
  draft = accept(
    service,
    await service.interpret(
      draft.quoteNo,
      draft.draftVersion,
      '재질만 투명으로',
    ),
  );
  const conflictId = draft.conflicts[0].conflictId;
  draft = accept(
    service,
    await service.interpret(draft.quoteNo, draft.draftVersion, '수량만 5개로'),
  );
  assert.equal(draft.items[0].quantity, 5);
  assert.equal(draft.conflicts[0].conflictId, conflictId);
  assert.ok(
    draft.questions.every((question) => question.conflictId === conflictId),
  );
  assert.equal(draft.intakeStatus, 'NEEDS_INPUT');
  draft = service.resolveConflict(
    draft.quoteNo,
    draft.draftVersion,
    conflictId,
    'KEEP_CURRENT',
  );
  assert.equal(draft.items[0].quantity, 5);
  assert.equal(draft.items[0].materialCode, 'STD_GREY');
  assert.deepEqual(draft.questions, []);
  assert.equal(draft.intakeStatus, 'READY_FOR_ESTIMATE');
});

const emptyItem = (itemNo: number) =>
  rawItem({
    line_ref: `ITEM-${itemNo}`,
    file_ref: files[itemNo - 1].fileId,
    material: null,
    quantity: null,
    raw_fields: { material: null, quantity: null, finishes: null, due: null },
  });

test('binding filled values clears only that item missing checks and preserves another item and common due question', async (t) => {
  const { service } = setup(t, [
    extraction([
      { ...emptyItem(1), due: { mode: 'DATE', date: '2026-11-02' } },
      { ...emptyItem(2), due: { mode: 'DATE', date: '2026-11-03' } },
      fileless(2),
    ]),
  ]);
  let draft = service.create(files, '2026-10-20T01:00:00Z');
  draft = accept(
    service,
    await service.interpret(
      draft.quoteNo,
      draft.draftVersion,
      '회색 2개, 파일은 미정이고 납기는 다르게',
    ),
  );
  const untouched = draft.questions.filter(
    (question) => question.itemNo === 2 || question.field === 'due',
  );
  assert.equal(untouched.length, 3);
  draft = service.bindCandidate(
    draft.quoteNo,
    draft.draftVersion,
    draft.unboundCandidates[0].candidateId,
    files[0],
    1,
  );
  assert.deepEqual(draft.questions, untouched);
  assert.equal(draft.items[0].quantity, 2);
  assert.equal(draft.items[1].quantity, null);
  assert.equal(draft.intakeStatus, 'NEEDS_INPUT');
});

test('binding a material-only candidate keeps the still-missing quantity question', async (t) => {
  const { service } = setup(t, [
    extraction([
      emptyItem(1),
      rawItem({
        ...fileless(2),
        quantity: null,
        raw_fields: {
          material: '회색',
          quantity: null,
          finishes: null,
          due: null,
        },
      }),
    ]),
  ]);
  let draft = service.create([files[0]]);
  draft = accept(
    service,
    await service.interpret(
      draft.quoteNo,
      draft.draftVersion,
      '회색, 수량과 파일 연결은 미정',
    ),
  );
  draft = service.bindCandidate(
    draft.quoteNo,
    draft.draftVersion,
    draft.unboundCandidates[0].candidateId,
    files[0],
    1,
  );
  assert.equal(draft.items[0].materialCode, 'STD_GREY');
  assert.equal(draft.items[0].quantity, null);
  assert.ok(draft.questions.length > 0);
  assert.ok(draft.questions.every((question) => question.field === 'quantity'));
  assert.ok(draft.issues.every((issue) => issue.field === 'quantity'));
  assert.equal(draft.intakeStatus, 'NEEDS_INPUT');
});

test('thanks does not erase an unanswered missing-value question', async (t) => {
  const { service } = setup(t, [
    extraction([emptyItem(1)]),
    extraction([], { intent: 'NON_ORDER' }),
  ]);
  let draft = service.create([files[0]]);
  draft = accept(
    service,
    await service.interpret(
      draft.quoteNo,
      draft.draftVersion,
      '재질과 수량은 아직 몰라요',
    ),
  );
  const questions = structuredClone(draft.questions);
  draft = accept(
    service,
    await service.interpret(draft.quoteNo, draft.draftVersion, '감사합니다'),
  );
  assert.deepEqual(draft.questions, questions);
  assert.equal(draft.intakeStatus, 'NEEDS_INPUT');
});
