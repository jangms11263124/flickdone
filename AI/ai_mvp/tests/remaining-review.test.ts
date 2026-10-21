import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { IntakeService } from '../src/service.js';
import { Store } from '../src/store.js';
import { ROOT } from '../src/assets.js';
import { optionErrors } from '../src/validation.js';
import { type Extraction, type Draft } from '../src/contracts.js';
import { loadDataset, readJsonl } from '../tools/dataset.js';
import type { ResponseRow } from '../tools/eval-types.js';
import { scoreRun } from '../tools/score.js';
import { FakeProvider, extraction, files, rawItem } from './helpers.js';

function serviceFor(t: TestContext, output: Extraction[]) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const provider = new FakeProvider(
    output.map((entry) => JSON.stringify(entry)),
  );
  return { service: new IntakeService(store, provider), store, provider };
}
function accept(service: IntakeService, draft: Draft) {
  return service.apply(
    draft.quoteNo,
    draft.draftVersion,
    draft.pending!.interpretationId,
  );
}
const unbound = (line_ref = 'NEW-1') =>
  rawItem({
    line_ref,
    file_ref: null,
    quantity: 2,
    raw_fields: {
      material: '회색',
      quantity: '2개',
      finishes: null,
      due: null,
    },
  });

test('fileless conditions survive acceptance and reload, then bind without another model call', async (t) => {
  const { service, store, provider } = serviceFor(t, [extraction([unbound()])]);
  let draft = service.create([]);
  draft = await service.interpret(draft.quoteNo, 1, '회색 2개');
  assert.deepEqual(draft.pending!.itemSuggestions[0].fields, {
    materialCode: 'STD_GREY',
    quantity: 2,
  });
  assert.equal(draft.items.length, 0);
  draft = accept(service, draft);
  const candidate = store.get(draft.quoteNo).unboundCandidates[0];
  assert.equal(candidate.fileId, null);
  assert.ok(candidate.evidence.some((entry) => entry.quote === '2개'));
  draft = service.bindCandidate(
    draft.quoteNo,
    draft.draftVersion,
    candidate.candidateId,
    files[1],
  );
  assert.deepEqual(
    draft.items.map((item) => [item.fileId, item.materialCode, item.quantity]),
    [['fil_two', 'STD_GREY', 2]],
  );
  assert.deepEqual(draft.questions, []);
  assert.deepEqual(draft.issues, []);
  assert.equal(draft.unboundCandidates.length, 0);
  assert.equal(store.get(draft.quoteNo).intakeStatus, 'READY_FOR_ESTIMATE');
  assert.equal(provider.calls, 1);
});

test('multiple files never receive an unbound candidate without an explicit file/item selection', async (t) => {
  const { service, store } = serviceFor(t, [extraction([unbound()])]);
  let draft = service.create(files);
  draft = accept(
    service,
    await service.interpret(draft.quoteNo, 1, '회색 2개'),
  );
  assert.ok(
    draft.items.every(
      (item) => item.materialCode === null && item.quantity === null,
    ),
  );
  const id = draft.unboundCandidates[0].candidateId;
  assert.throws(() =>
    service.bindCandidate(draft.quoteNo, draft.draftVersion, id, files[1], 1),
  );
  assert.equal(
    store.get(draft.quoteNo).unboundCandidates[0].fields.quantity,
    2,
  );
  draft = service.bindCandidate(
    draft.quoteNo,
    draft.draftVersion,
    id,
    files[1],
    2,
  );
  assert.equal(draft.items[0].quantity, null);
  assert.equal(draft.items[1].quantity, 2);
  assert.equal(draft.items[1].materialCode, 'STD_GREY');
});

test('unbound candidates survive unrelated manual edits and a later non-order interpretation', async (t) => {
  const { service } = serviceFor(t, [
    extraction([unbound()]),
    extraction([], { intent: 'NON_ORDER' }),
  ]);
  let draft = service.create([files[0]]);
  draft = await service.interpret(draft.quoteNo, 1, '회색 2개');
  const id = draft.unboundCandidates[0].candidateId;
  draft = service.patchItem(draft.quoteNo, draft.draftVersion, 1, {
    materialCode: 'STD_WHITE',
    quantity: 4,
  });
  assert.equal(draft.unboundCandidates[0].candidateId, id);
  draft = accept(
    service,
    await service.interpret(draft.quoteNo, draft.draftVersion, '안녕하세요'),
  );
  assert.equal(draft.unboundCandidates[0].fields.quantity, 2);
  assert.equal(draft.intakeStatus, 'NEEDS_INPUT');
  draft = service.bindCandidate(
    draft.quoteNo,
    draft.draftVersion,
    id,
    files[1],
  );
  assert.deepEqual(
    draft.items.map((item) => item.quantity),
    [4, 2],
  );
  assert.equal(draft.intakeStatus, 'READY_FOR_ESTIMATE');
});

test('binding one unbound candidate preserves the other candidate and question', async (t) => {
  const { service } = serviceFor(t, [
    extraction([unbound('NEW-1'), unbound('NEW-2')]),
  ]);
  let draft = service.create([]);
  draft = accept(
    service,
    await service.interpret(draft.quoteNo, 1, '회색 2개씩 두 품목'),
  );
  const [one, two] = draft.unboundCandidates;
  draft = service.bindCandidate(
    draft.quoteNo,
    draft.draftVersion,
    one.candidateId,
    files[0],
  );
  assert.equal(draft.unboundCandidates[0].candidateId, two.candidateId);
  assert.ok(
    draft.questions.every((entry) => entry.candidateId === two.candidateId),
  );
  assert.equal(draft.intakeStatus, 'NEEDS_INPUT');
});

test('a retained candidate and a later proposal with the same lineRef cannot overwrite or auto-bind each other', async (t) => {
  const { service } = serviceFor(t, [
    extraction([
      rawItem({
        line_ref: 'NEW-1',
        file_ref: null,
        material: 'CLEAR',
        quantity: 2,
        finishes: { mode: 'specified', codes: ['PAINTING'] },
        raw_fields: {
          material: '투명',
          quantity: '2개',
          finishes: '도색',
          due: null,
        },
      }),
    ]),
    extraction([
      rawItem({
        line_ref: 'NEW-1',
        quantity: 4,
        raw_fields: {
          material: '회색',
          quantity: '4개',
          finishes: null,
          due: null,
        },
      }),
    ]),
  ]);
  let draft = service.create([files[0]]);
  draft = accept(
    service,
    await service.interpret(draft.quoteNo, 1, '투명 2개 도색, 파일은 나중에'),
  );
  const candidateId = draft.unboundCandidates[0].candidateId;
  const conflictId = draft.conflicts[0].conflictId;
  draft = await service.interpret(
    draft.quoteNo,
    draft.draftVersion,
    '첫 파일의 다른 품목은 회색 4개',
  );
  draft = service.resolveConflict(
    draft.quoteNo,
    draft.draftVersion,
    conflictId,
    'USE_REQUESTED_MATERIAL',
  );
  assert.equal(
    draft.pending!.itemSuggestions[0].fields.materialCode,
    'STD_GREY',
  );
  assert.equal(draft.unboundCandidates[0].fields.materialCode, 'CLEAR');
  draft = accept(service, draft);
  assert.equal(draft.items[1].materialCode, 'STD_GREY');
  assert.equal(draft.items[1].quantity, 4);
  const question = draft.questions.find(
    (entry) => entry.candidateId === candidateId && entry.field === 'item',
  )!;
  assert.equal(question.itemNo, null);
  assert.equal(draft.unboundCandidates[0].fileId, null);
});

for (const chooseBeforeApply of [false, true]) {
  test(`merged material/finish conflict is held and a valid chosen combination applies (${chooseBeforeApply ? 'before' : 'after'} acceptance)`, async (t) => {
    const { service, store } = serviceFor(t, [
      extraction([
        rawItem({
          material: 'CLEAR',
          quantity: 5,
          raw_fields: {
            material: '투명',
            quantity: '5개',
            finishes: null,
            due: null,
          },
        }),
      ]),
    ]);
    let draft = service.create([files[0]]);
    draft = service.patchItem(draft.quoteNo, 1, 1, {
      materialCode: 'STD_GREY',
      quantity: 3,
      finishCodes: ['PAINTING'],
    });
    draft = await service.interpret(
      draft.quoteNo,
      draft.draftVersion,
      '투명으로 바꾸고 5개',
    );
    assert.equal(
      draft.pending!.itemSuggestions[0].fields.materialCode,
      undefined,
    );
    const conflict = draft.conflicts[0];
    assert.ok(
      conflict.options.some((entry) => entry.optionId === 'KEEP_CURRENT'),
    );
    for (const option of conflict.options)
      assert.deepEqual(
        optionErrors({
          ...draft.items[0],
          ...draft.pending!.itemSuggestions[0].fields,
          ...option.fields,
        }),
        [],
      );
    if (!chooseBeforeApply) {
      draft = accept(service, draft);
      assert.equal(draft.items[0].materialCode, 'STD_GREY');
      assert.deepEqual(draft.items[0].finishCodes, ['PAINTING']);
      assert.equal(draft.items[0].quantity, 5);
    }
    assert.throws(() =>
      service.resolveConflict(
        draft.quoteNo,
        draft.draftVersion,
        conflict.conflictId,
        'INVENTED_OPTION',
      ),
    );
    draft = service.resolveConflict(
      draft.quoteNo,
      draft.draftVersion,
      conflict.conflictId,
      'USE_REQUESTED_MATERIAL',
    );
    if (chooseBeforeApply) {
      assert.equal(draft.items[0].materialCode, 'STD_GREY');
      draft = accept(service, draft);
    }
    assert.equal(draft.items[0].materialCode, 'CLEAR');
    assert.deepEqual(draft.items[0].finishCodes, []);
    assert.equal(draft.items[0].quantity, 5);
    assert.deepEqual(draft.conflicts, []);
    assert.deepEqual(draft.questions, []);
    assert.equal(store.get(draft.quoteNo).intakeStatus, 'READY_FOR_ESTIMATE');
  });
}

test('keeping the current combination resolves the conflict without accepting the material change', async (t) => {
  const { service } = serviceFor(t, [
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
  ]);
  let draft = service.create([files[0]]);
  draft = service.patchItem(draft.quoteNo, 1, 1, {
    materialCode: 'STD_GREY',
    quantity: 3,
    finishCodes: ['PAINTING'],
  });
  draft = await service.interpret(
    draft.quoteNo,
    draft.draftVersion,
    '투명으로 변경',
  );
  draft = service.resolveConflict(
    draft.quoteNo,
    draft.draftVersion,
    draft.conflicts[0].conflictId,
    'KEEP_CURRENT',
  );
  draft = accept(service, draft);
  assert.deepEqual(
    [draft.items[0].materialCode, draft.items[0].finishCodes],
    ['STD_GREY', ['PAINTING']],
  );
  assert.equal(draft.intakeStatus, 'READY_FOR_ESTIMATE');
});

test('manual editing cancels an unaccepted new-item conflict without leaving an orphan question', async (t) => {
  const { service } = serviceFor(t, [
    extraction([
      rawItem({
        line_ref: 'NEW-1',
        material: 'CLEAR',
        finishes: { mode: 'specified', codes: ['PAINTING'] },
        raw_fields: {
          material: '투명',
          quantity: '3개',
          finishes: '도색',
          due: null,
        },
      }),
    ]),
  ]);
  let draft = service.create([files[0]]);
  draft = await service.interpret(
    draft.quoteNo,
    1,
    '같은 파일을 투명 3개 도색',
  );
  assert.equal(draft.conflicts[0].itemNo, null);
  draft = service.patchItem(draft.quoteNo, draft.draftVersion, 1, {
    materialCode: 'STD_GREY',
    quantity: 2,
  });
  assert.equal(draft.pending, null);
  assert.deepEqual(draft.conflicts, []);
  assert.deepEqual(draft.questions, []);
  assert.equal(draft.intakeStatus, 'READY_FOR_ESTIMATE');
});

test('material changes also hold an incompatible existing layer height and offer only supported layers', async (t) => {
  const { service } = serviceFor(t, [
    extraction([
      rawItem({
        material: 'TOUGH_2000',
        quantity: null,
        raw_fields: {
          material: '고강도',
          quantity: null,
          finishes: null,
          due: null,
        },
      }),
    ]),
  ]);
  let draft = service.create([files[0]]);
  draft = service.patchItem(draft.quoteNo, 1, 1, {
    materialCode: 'STD_GREY',
    quantity: 3,
    layerHeightMm: 0.05,
    finishCodes: ['PAINTING'],
  });
  draft = await service.interpret(
    draft.quoteNo,
    draft.draftVersion,
    '고강도로 변경',
  );
  assert.ok(draft.questions.some((entry) => entry.field === 'layer_height_mm'));
  const conflict = draft.conflicts[0];
  const option = conflict.options.find(
    (entry) => entry.optionId === 'USE_REQUESTED_MATERIAL',
  )!;
  assert.equal(option.fields.layerHeightMm, 0.1);
  assert.deepEqual(option.fields.finishCodes, []);
  draft = service.resolveConflict(
    draft.quoteNo,
    draft.draftVersion,
    conflict.conflictId,
    option.optionId,
  );
  draft = accept(service, draft);
  assert.deepEqual(optionErrors(draft.items[0], false), []);
});

function runDirectory(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'intake-review-'));
  t.after(() => {
    assert.equal(dirname(directory), resolve(tmpdir()));
    assert.ok(basename(directory).startsWith('intake-review-'));
    rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}
const archivedRows = () =>
  readJsonl<ResponseRow>(
    resolve(ROOT, 'evaluation/reports/2026-10-20/final-r5/responses.jsonl'),
  );
function plan(
  directory: string,
  rows: ResponseRow[],
  ids = [...loadDataset().inputs.keys()],
  status = 'COMPLETED',
) {
  writeFileSync(
    join(directory, 'responses.jsonl'),
    rows.map((row) => JSON.stringify(row)).join('\n'),
  );
  writeFileSync(
    join(directory, 'attempts.jsonl'),
    rows.map((row) => JSON.stringify({ ...row, attempt: 1 })).join('\n'),
  );
  writeFileSync(
    join(directory, 'manifest.json'),
    JSON.stringify({
      caseIds: ids,
      expectedCases: ids.length,
      status,
      sourcesUnchanged: true,
    }),
  );
}

test('one response out of 36 reports 35 unexecuted cases and suppresses final and first-response accuracy', (t) => {
  const directory = runDirectory(t);
  plan(directory, archivedRows().slice(0, 1));
  const { summary } = scoreRun(directory);
  assert.equal(summary.planned_cases, 36);
  assert.equal(summary.executed_cases, 1);
  assert.equal(summary.not_executed_cases, 35);
  assert.equal(summary.completion_status, 'INCOMPLETE');
  assert.equal(summary.core_field_accuracy, null);
  assert.equal(summary.executed_core_field_accuracy, 1);
  assert.equal(
    (summary.first_attempt as Record<string, unknown>).core_field_accuracy,
    null,
  );
});

test('an interrupted run with no response file still reports all planned cases as unexecuted', (t) => {
  const directory = runDirectory(t);
  writeFileSync(
    join(directory, 'manifest.json'),
    JSON.stringify({
      caseIds: [...loadDataset().inputs.keys()],
      expectedCases: 36,
      status: 'RUNNING',
    }),
  );
  const { summary } = scoreRun(directory);
  assert.equal(summary.executed_cases, 0);
  assert.equal(summary.not_executed_cases, 36);
  assert.equal(summary.completion_status, 'RUNNING');
  assert.equal(summary.core_field_accuracy, null);
});

test('a completed selected-case run is labeled separately from the full dataset', (t) => {
  const directory = runDirectory(t);
  const rows = archivedRows().slice(0, 2);
  plan(
    directory,
    rows,
    rows.map((row) => row.case_id),
  );
  const { summary } = scoreRun(directory);
  assert.equal(summary.completion_status, 'COMPLETED');
  assert.equal(summary.evaluation_scope, 'SELECTED_CASES');
  assert.equal(summary.full_dataset_cases, 36);
  assert.equal(summary.planned_cases, 2);
  assert.equal(summary.not_executed_cases, 0);
});

test('all 36 responses keep their scores while an interrupted or invalid manifest suppresses final accuracy', (t) => {
  const directory = runDirectory(t);
  plan(directory, archivedRows());
  const complete = scoreRun(directory);
  assert.equal(complete.summary.completion_status, 'COMPLETED');
  assert.equal(complete.summary.core_field_accuracy, 1);
  plan(directory, archivedRows(), undefined, 'INCOMPLETE');
  const stopped = scoreRun(directory);
  assert.deepEqual(stopped.scores, complete.scores);
  assert.equal(stopped.summary.core_field_accuracy, null);
  const manifest = JSON.parse(
    readFileSync(join(directory, 'manifest.json'), 'utf8'),
  ) as Record<string, unknown>;
  manifest.sourcesUnchanged = false;
  writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest));
  assert.equal(
    scoreRun(directory).summary.completion_status,
    'INVALID_SOURCE_CHANGED',
  );
});

test('duplicate plans and out-of-plan responses cannot create a valid-looking summary', (t) => {
  const directory = runDirectory(t);
  const rows = archivedRows().slice(0, 2);
  plan(directory, rows, [rows[0].case_id, rows[0].case_id]);
  assert.throws(() => scoreRun(directory));
  plan(directory, rows, [rows[0].case_id]);
  assert.throws(() => scoreRun(directory));
});

test('scoreRun refuses to overwrite the historical archive', () => {
  assert.throws(() =>
    scoreRun(resolve(ROOT, 'evaluation/reports/2026-10-20/final-r5'), true),
  );
});

test('fileless candidate fields and evidence survive closing and reopening the local store', async (t) => {
  const directory = runDirectory(t);
  let store = new Store(join(directory, 'candidate.sqlite'));
  try {
    let service = new IntakeService(
      store,
      new FakeProvider([JSON.stringify(extraction([unbound()]))]),
    );
    let draft = service.create([]);
    draft = accept(
      service,
      await service.interpret(draft.quoteNo, 1, '회색 2개'),
    );
    const id = draft.unboundCandidates[0].candidateId;
    store.close();
    store = new Store(join(directory, 'candidate.sqlite'));
    service = new IntakeService(store, new FakeProvider());
    assert.equal(
      store.get(draft.quoteNo).unboundCandidates[0].fields.quantity,
      2,
    );
    draft = service.bindCandidate(
      draft.quoteNo,
      draft.draftVersion,
      id,
      files[0],
    );
    assert.equal(draft.items[0].quantity, 2);
  } finally {
    store.close();
  }
});

test('all 36 archived final responses replay through proposal generation and safe customer acceptance', async (t) => {
  const ds = loadDataset();
  for (const row of archivedRows()) {
    const input = ds.inputs.get(row.case_id)!;
    const { service, provider } = serviceFor(t, [
      JSON.parse(row.raw_output!) as Extraction,
    ]);
    let draft = service.create(
      input.files.map((file) => ({
        fileId: file.file_ref,
        fileName: file.file_name,
        unit: file.unit.toLowerCase() === 'inch' ? 'INCH' : 'MM',
      })),
      input.reference_datetime,
    );
    draft = await service.interpret(draft.quoteNo, 1, input.user_text);
    assert.ok(draft.pending, row.case_id);
    draft = accept(service, draft);
    for (const item of draft.items)
      assert.deepEqual(optionErrors(item), [], row.case_id);
    assert.equal(provider.calls, 1, row.case_id);
  }
});
