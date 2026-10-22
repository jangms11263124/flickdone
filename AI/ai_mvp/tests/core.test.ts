import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve, dirname, basename } from 'node:path';
import { ROOT, policy, rawSchema, toServerSchema } from '../src/assets.js';
import { IntakeService } from '../src/service.js';
import { Store, mask } from '../src/store.js';
import { parseExtraction, parseSpec } from '../src/validation.js';
import { FakeProvider, extraction, rawItem, files } from './helpers.js';

function setup(t: TestContext, outputs: unknown[] = []) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const provider = new FakeProvider(
    outputs.map((o) =>
      o instanceof Error ? o : typeof o === 'string' ? o : JSON.stringify(o),
    ),
  );
  const service = new IntakeService(store, provider);
  const draft = service.create([files[0]], '2026-10-20T01:00:00Z');
  return { store, provider, service, draft };
}
const code = (expected: string) => (error: unknown) =>
  error instanceof Error && 'code' in error && error.code === expected;

test('wire schema drops unsupported keys, internal schema still rejects duplicates', () => {
  const snapshot = JSON.stringify(rawSchema);
  assert.ok(!JSON.stringify(toServerSchema(rawSchema)).includes('uniqueItems'));
  assert.equal(JSON.stringify(rawSchema), snapshot);
  assert.equal(
    rawSchema.properties.items.items.properties.quantity.maximum,
    10000,
  );
  assert.throws(
    () =>
      parseExtraction(
        JSON.stringify(
          extraction([
            rawItem({
              finishes: { mode: 'specified', codes: ['SANDING', 'SANDING'] },
            }),
          ]),
        ),
      ),
    code('SCHEMA_INVALID'),
  );
  assert.deepEqual(
    toServerSchema({
      properties: { uniqueItems: { type: 'array', uniqueItems: true } },
    }),
    { properties: { uniqueItems: { type: 'array' } } },
  );
});
test('interpretation is a proposal; customer accepts, edits, and reloads quantity 5', async (t) => {
  const { service, store, draft } = setup(t, [extraction()]);
  const interpreted = await service.interpret(draft.quoteNo, 1, '회색으로 3개');
  assert.equal(interpreted.items[0].quantity, null);
  const accepted = service.apply(
    draft.quoteNo,
    interpreted.draftVersion,
    interpreted.pending!.interpretationId,
  );
  assert.equal(accepted.items[0].quantity, 3);
  assert.equal(accepted.items[0].layerHeightMm, 0.1);
  const edited = service.patchItem(draft.quoteNo, accepted.draftVersion, 1, {
    quantity: 5,
  });
  assert.equal(store.get(draft.quoteNo).items[0].quantity, 5);
  assert.equal(edited.intakeStatus, 'READY_FOR_ESTIMATE');
});
test('schema failure retries once and preserves both attempts', async (t) => {
  const { service, store, provider, draft } = setup(t, ['{bad', extraction()]);
  const result = await service.interpret(draft.quoteNo, 1, '회색 3개');
  assert.ok(result.pending);
  assert.equal(provider.calls, 2);
  const rows = store.db
    .prepare('SELECT attempt_no,schema_valid FROM ai_call_logs ORDER BY id')
    .all();
  assert.deepEqual(
    rows.map((r) => [r.attempt_no, r.schema_valid]),
    [
      [1, 0],
      [2, 1],
    ],
  );
});
test('invalid quantity cannot be clamped to one behind an invalid issue', () => {
  const value = extraction([rawItem({ quantity: 1 })], {
    issues: [
      {
        line_ref: 'ITEM-1',
        file_ref: 'fil_one',
        field: 'quantity',
        type: 'invalid',
        evidence: '0개',
      },
    ],
  });
  assert.throws(
    () => parseExtraction(JSON.stringify(value)),
    code('SCHEMA_INVALID'),
  );
});
test('explicit no-finish mode cannot carry requested finish codes', () => {
  assert.throws(
    () =>
      parseExtraction(
        JSON.stringify(
          extraction([
            rawItem({
              finishes: { mode: 'explicit_none', codes: ['CLEAR_COAT'] },
            }),
          ]),
        ),
      ),
    code('SCHEMA_INVALID'),
  );
});
test('two failed rounds fall back to manual input and retain a review reason', async (t) => {
  const { service, draft } = setup(t, ['bad', 'bad', 'bad', 'bad']);
  const first = await service.interpret(draft.quoteNo, 1, '회색 3개');
  assert.equal(first.intakeStatus, 'MANUAL_INPUT_REQUIRED');
  assert.equal(first.failedRounds, 1);
  const second = await service.interpret(
    draft.quoteNo,
    first.draftVersion,
    '회색 3개',
  );
  assert.ok(second.reviewReasons.includes('AI_REPEATED_FAILURE'));
  const edited = service.patchItem(draft.quoteNo, second.draftVersion, 1, {
    quantity: 3,
    materialCode: 'STD_GREY',
  });
  assert.equal(edited.intakeStatus, 'READY_FOR_ESTIMATE');
  assert.ok(edited.reviewReasons.includes('AI_REPEATED_FAILURE'));
});
test('a missing material issue cannot coexist with a guessed CLEAR material', () => {
  const item = rawItem({
    material: 'CLEAR',
    quantity: 2,
    finishes: { mode: 'specified', codes: ['CLEAR_COAT'] },
    raw_fields: {
      material: null,
      quantity: '2개',
      finishes: '투명 코팅',
      due: null,
    },
  });
  const value = extraction([item], {
    issues: [
      {
        line_ref: 'ITEM-1',
        file_ref: 'fil_one',
        field: 'material',
        type: 'missing',
        evidence: null,
      },
    ],
  });
  assert.throws(
    () => parseExtraction(JSON.stringify(value)),
    code('SCHEMA_INVALID'),
  );
});
test('material without a selection quote is rejected unless already confirmed', (t) => {
  const { service, draft } = setup(t);
  const context = { draft, text: '투명 코팅해서 2개', policy };
  const raw = JSON.stringify(
    extraction([
      rawItem({
        material: 'CLEAR',
        raw_fields: {
          material: null,
          quantity: '2개',
          finishes: '투명 코팅',
          due: null,
        },
      }),
    ]),
  );
  assert.throws(() => parseExtraction(raw, context), code('SCHEMA_INVALID'));
  const confirmed = service.patchItem(draft.quoteNo, 1, 1, {
    materialCode: 'CLEAR',
  });
  assert.equal(
    parseExtraction(raw, { ...context, draft: confirmed }).items[0].material,
    'CLEAR',
  );
});
test('finish-only input keeps material missing while preserving the requested finish', async (t) => {
  const value = extraction(
    [
      rawItem({
        material: null,
        quantity: 2,
        finishes: { mode: 'specified', codes: ['CLEAR_COAT'] },
        raw_fields: {
          material: null,
          quantity: '2개',
          finishes: '투명 코팅',
          due: null,
        },
      }),
    ],
    {
      issues: [
        {
          line_ref: 'ITEM-1',
          file_ref: 'fil_one',
          field: 'material',
          type: 'missing',
          evidence: null,
        },
      ],
      clarification_questions: [
        {
          line_refs: ['ITEM-1'],
          file_refs: ['fil_one'],
          fields: ['material'],
          question: '어떤 재질로 제작할까요?',
        },
      ],
    },
  );
  const { service, draft } = setup(t, [value]);
  const next = await service.interpret(draft.quoteNo, 1, '투명 코팅해서 2개');
  assert.deepEqual(next.pending!.itemSuggestions[0].fields, {
    quantity: 2,
    finishCodes: ['CLEAR_COAT'],
  });
  assert.deepEqual(
    next.questions.map((q) => q.field),
    ['material'],
  );
});
test('missing file does not invalidate an explicit material or positive quantity', async (t) => {
  const item = rawItem({
    line_ref: 'NEW-1',
    file_ref: null,
    material: 'CLEAR',
    quantity: 4,
    raw_fields: {
      material: '투명 레진',
      quantity: '4개',
      finishes: null,
      due: null,
    },
  });
  const value = extraction([item], {
    issues: [
      {
        line_ref: 'NEW-1',
        file_ref: null,
        field: 'item',
        type: 'missing',
        evidence: null,
      },
    ],
    clarification_questions: [
      {
        line_refs: ['NEW-1'],
        file_refs: [],
        fields: ['item'],
        question: '제작할 3D 파일을 업로드해주세요.',
      },
    ],
  });
  assert.equal(parseExtraction(JSON.stringify(value)).items[0].quantity, 4);
  const { service, store } = setup(t, [value]);
  const draft = service.create([], '2026-10-20T01:00:00Z');
  const next = await service.interpret(draft.quoteNo, 1, '투명 레진 4개 견적');
  assert.ok(next.pending);
  assert.deepEqual(
    next.questions.map((q) => q.field),
    ['item'],
  );
  assert.equal(next.intakeStatus, 'NEEDS_INPUT');
  const log = store.db
    .prepare('SELECT raw_output FROM ai_call_logs ORDER BY id DESC LIMIT 1')
    .get()!;
  assert.equal(JSON.parse(String(log.raw_output)).items[0].quantity, 4);
});
test('followup carries current options and updates only answered fields', async (t) => {
  const first = extraction([
    rawItem({
      quantity: null,
      raw_fields: {
        material: '회색',
        quantity: null,
        finishes: null,
        due: null,
      },
    }),
  ]);
  const second = extraction([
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
  ]);
  const { service, provider, draft } = setup(t, [first, second]);
  let next = await service.interpret(draft.quoteNo, 1, '회색으로');
  next = service.apply(
    draft.quoteNo,
    next.draftVersion,
    next.pending!.interpretationId,
  );
  assert.equal(next.clarificationRounds, 0);
  assert.ok(next.questions.some((q) => q.field === 'quantity'));
  next = await service.interpret(
    draft.quoteNo,
    next.draftVersion,
    '5개',
    next.questions.map((q) => q.questionId),
  );
  assert.equal(next.clarificationRounds, 1);
  assert.equal(provider.contexts[1].draft.items[0].materialCode, 'STD_GREY');
  next = service.apply(
    draft.quoteNo,
    next.draftVersion,
    next.pending!.interpretationId,
  );
  assert.equal(next.items[0].materialCode, 'STD_GREY');
  assert.equal(next.items[0].quantity, 5);
});
test('initial extraction is not a clarification round; only two followups allowed', async (t) => {
  const missing = extraction([
    rawItem({
      material: null,
      quantity: null,
      raw_fields: { material: null, quantity: null, finishes: null, due: null },
    }),
  ]);
  const { service, draft } = setup(t, [missing, missing, missing]);
  let next = await service.interpret(draft.quoteNo, 1, '제작할게요');
  for (let round = 1; round <= 2; round++) {
    next = await service.interpret(
      draft.quoteNo,
      next.draftVersion,
      '아직 몰라요',
    );
    assert.equal(next.clarificationRounds, round);
  }
  assert.ok(next.reviewReasons.includes('AI_UNRESOLVED'));
  await assert.rejects(
    service.interpret(draft.quoteNo, next.draftVersion, '아직 몰라요'),
    code('CLARIFICATION_LIMIT'),
  );
});
test('an invalid quantity must not discard an independently selected material', () => {
  const raw = extraction(
    [
      rawItem({
        material: null,
        quantity: null,
        raw_fields: {
          material: '화이트',
          quantity: '1.5개',
          finishes: null,
          due: null,
        },
      }),
    ],
    {
      issues: [
        {
          line_ref: 'ITEM-1',
          file_ref: 'fil_one',
          field: 'quantity',
          type: 'invalid',
          evidence: '1.5개',
        },
      ],
    },
  );
  assert.throws(
    () => parseExtraction(JSON.stringify(raw)),
    code('SCHEMA_INVALID'),
  );
  raw.items[0].material = 'STD_WHITE';
  assert.equal(
    parseExtraction(JSON.stringify(raw)).items[0].material,
    'STD_WHITE',
  );
});
test('unsupported known finishes remain in the request but are blocked from application', async (t) => {
  const item = rawItem({
    material: 'FLEXIBLE_80A',
    finishes: { mode: 'specified', codes: [] },
    raw_fields: {
      material: '연질',
      quantity: '3개',
      finishes: '샌딩',
      due: null,
    },
  });
  const value = extraction([item], {
    issues: [
      {
        line_ref: 'ITEM-1',
        file_ref: 'fil_one',
        field: 'finishes',
        type: 'unsupported',
        evidence: '샌딩',
      },
    ],
  });
  assert.throws(
    () => parseExtraction(JSON.stringify(value)),
    code('SCHEMA_INVALID'),
  );
  item.finishes.codes = ['SANDING'];
  assert.equal(
    parseExtraction(JSON.stringify(value)).items[0].finishes.codes[0],
    'SANDING',
  );
  const { service, draft } = setup(t, [value]);
  const next = await service.interpret(draft.quoteNo, 1, '연질 3개 샌딩');
  assert.equal(next.pending!.itemSuggestions[0].fields.finishCodes, undefined);
  assert.ok(next.questions.some((q) => q.field === 'finishes'));
});
test('past or conflicted dates cannot remain confirmed alongside a question', (t) => {
  const { draft } = setup(t);
  const value = extraction([
    rawItem({ due: { mode: 'DATE', date: '2026-10-12' } }),
  ]);
  assert.throws(
    () =>
      parseExtraction(JSON.stringify(value), {
        draft,
        text: '10월 12일까지',
        policy,
      }),
    code('SCHEMA_INVALID'),
  );
  value.issues.push({
    line_ref: 'ITEM-1',
    file_ref: 'fil_one',
    field: 'due',
    type: 'invalid',
    evidence: '10월 12일까지',
  });
  assert.throws(
    () => parseExtraction(JSON.stringify(value)),
    code('SCHEMA_INVALID'),
  );
  value.items[0].due = { mode: 'NEEDS_CONFIRMATION', date: null };
  assert.equal(parseExtraction(JSON.stringify(value)).items[0].due.date, null);
});
test('a finish conflict cannot carry a confirmed painting request', () => {
  const value = extraction(
    [rawItem({ finishes: { mode: 'specified', codes: ['PAINTING'] } })],
    {
      issues: [
        {
          line_ref: 'ITEM-1',
          file_ref: 'fil_one',
          field: 'finishes',
          type: 'conflict',
          evidence: '도색, 후처리 없음',
        },
      ],
    },
  );
  assert.throws(
    () => parseExtraction(JSON.stringify(value)),
    code('SCHEMA_INVALID'),
  );
  value.items[0].finishes = { mode: 'needs_confirmation', codes: [] };
  assert.equal(
    parseExtraction(JSON.stringify(value)).items[0].finishes.mode,
    'needs_confirmation',
  );
});
test('multi-file question targets must match the file refs of their item lines', () => {
  const value = extraction(
    [rawItem({ line_ref: 'NEW-1', file_ref: null, quantity: null })],
    {
      clarification_questions: [
        {
          line_refs: ['NEW-1'],
          file_refs: ['fil_one', 'fil_two'],
          fields: ['quantity'],
          question: '수량은 합계인가요, 파일별인가요?',
        },
      ],
    },
  );
  assert.throws(
    () => parseExtraction(JSON.stringify(value)),
    code('SCHEMA_INVALID'),
  );
  value.items = [
    rawItem({ quantity: null }),
    rawItem({ line_ref: 'ITEM-2', file_ref: 'fil_two', quantity: null }),
  ];
  value.clarification_questions[0].line_refs = ['ITEM-1', 'ITEM-2'];
  assert.equal(parseExtraction(JSON.stringify(value)).items.length, 2);
});
test('late model output cannot overwrite a manual customer edit', async (t) => {
  let release!: (value: string) => void;
  const pending = new Promise<string>((resolve) => {
    release = resolve;
  });
  const { service, store, draft } = setup(t, [() => pending]);
  const job = service.interpret(draft.quoteNo, 1, '회색 3개');
  service.patchItem(draft.quoteNo, 1, 1, { quantity: 5 });
  release(JSON.stringify(extraction()));
  await assert.rejects(job, code('DRAFT_VERSION_CHANGED'));
  assert.equal(store.get(draft.quoteNo).items[0].quantity, 5);
  assert.equal(store.get(draft.quoteNo).pending, null);
});
test('two files retain separate material and quantity assignments', async (t) => {
  const { service } = setup(t, [
    extraction([
      rawItem(),
      rawItem({
        line_ref: 'ITEM-2',
        file_ref: 'fil_two',
        material: 'STD_WHITE',
        quantity: 5,
      }),
    ]),
  ]);
  const draft = service.create(files, '2026-10-20T01:00:00Z');
  let next = await service.interpret(
    draft.quoteNo,
    1,
    '첫 파일 회색 3개, 두 번째 흰색 5개',
  );
  next = service.apply(
    draft.quoteNo,
    next.draftVersion,
    next.pending!.interpretationId,
  );
  assert.deepEqual(
    next.items.map((i) => [i.fileId, i.materialCode, i.quantity]),
    [
      ['fil_one', 'STD_GREY', 3],
      ['fil_two', 'STD_WHITE', 5],
    ],
  );
});
test('same file can have two option lines, server assigns the new number', async (t) => {
  const { service, draft } = setup(t, [
    extraction([
      rawItem(),
      rawItem({ line_ref: 'NEW-1', material: 'STD_WHITE', quantity: 5 }),
    ]),
  ]);
  let next = await service.interpret(draft.quoteNo, 1, '회색 3개, 흰색 5개');
  assert.deepEqual(
    next.pending!.itemSuggestions.map((i) => i.itemNo),
    [1, null],
  );
  next = service.apply(
    draft.quoteNo,
    next.draftVersion,
    next.pending!.interpretationId,
  );
  assert.deepEqual(
    next.items.map((i) => [i.itemNo, i.quantity]),
    [
      [1, 3],
      [2, 5],
    ],
  );
  next = service.removeItem(draft.quoteNo, next.draftVersion, 2);
  next = service.addItem(draft.quoteNo, next.draftVersion, 'fil_one');
  assert.equal(next.items[1].itemNo, 3);
});
test('unsupported layer and material/finish combinations require confirmation', async (t) => {
  const { service, draft } = setup(t, [
    extraction([rawItem({ material: 'FLEXIBLE_80A', layer_height_mm: 0.05 })]),
  ]);
  const next = await service.interpret(
    draft.quoteNo,
    1,
    '연질 3개 고정밀 0.05mm',
  );
  assert.ok(next.questions.some((q) => q.field === 'layer_height_mm'));
  assert.equal(
    next.pending!.itemSuggestions[0].fields.layerHeightMm,
    undefined,
  );
  assert.throws(
    () =>
      service.patchItem(draft.quoteNo, next.draftVersion, 1, {
        materialCode: 'FLEXIBLE_80A',
        layerHeightMm: 0.05,
      }),
    code('OPTIONS_INVALID'),
  );
  assert.throws(
    () =>
      service.patchItem(draft.quoteNo, next.draftVersion, 1, {
        materialCode: 'STD_GREY',
        finishCodes: ['CLEAR_COAT'],
      }),
    code('OPTIONS_INVALID'),
  );
});
test('100 is valid and reviewed, 10001 is rejected by service validation', (t) => {
  const { service, draft } = setup(t);
  let next = service.patchItem(draft.quoteNo, 1, 1, {
    quantity: 99,
    materialCode: 'STD_GREY',
  });
  assert.ok(!next.reviewReasons.includes('QUANTITY_LIMIT'));
  next = service.patchItem(draft.quoteNo, next.draftVersion, 1, {
    quantity: 100,
  });
  assert.ok(next.reviewReasons.includes('QUANTITY_LIMIT'));
  assert.throws(
    () =>
      service.patchItem(draft.quoteNo, next.draftVersion, 1, {
        quantity: 10001,
      }),
    code('OPTIONS_INVALID'),
  );
  assert.throws(
    () =>
      service.patchItem(draft.quoteNo, next.draftVersion, 1, { quantity: 0 }),
    code('OPTIONS_INVALID'),
  );
});
test('different line due dates never choose an arbitrary common date', async (t) => {
  const { service, draft } = setup(t, [
    extraction([
      rawItem({ due: { mode: 'DATE', date: '2026-11-02' } }),
      rawItem({ line_ref: 'NEW-1', due: { mode: 'DATE', date: '2026-11-03' } }),
    ]),
  ]);
  const next = await service.interpret(draft.quoteNo, 1, '납기를 다르게');
  assert.ok(next.questions.some((q) => q.field === 'due'));
  assert.equal(next.pending!.commonSuggestion.requestedDueDate, undefined);
  assert.throws(
    () => service.patchDue(draft.quoteNo, next.draftVersion, '2026-02-30'),
    code('VALIDATION_FAILED'),
  );
});
test('unknown file references cannot be applied', async (t) => {
  const bad = extraction([rawItem({ file_ref: 'fil_other_owner' })]);
  const { service, draft } = setup(t, [bad, bad]);
  const next = await service.interpret(draft.quoteNo, 1, '회색 3개');
  assert.equal(next.pending, null);
  assert.equal(next.intakeStatus, 'MANUAL_INPUT_REQUIRED');
});
test('spec pages and field evidence stay attached to their source', async (t) => {
  const { service, draft } = setup(t, [extraction()]);
  let next = await service.readSpec(draft.quoteNo, 1, 'fil_spec_1', [
    { page: 1, dataUrl: 'data:image/png;base64,TEST' },
  ]);
  next = await service.interpret(
    draft.quoteNo,
    next.draftVersion,
    '사양서대로 제작해주세요',
  );
  assert.ok(
    next.pending!.itemSuggestions[0].evidence.some(
      (e) =>
        e.source === 'SPEC_DOC' &&
        e.page === 1 &&
        e.specFileId === 'fil_spec_1',
    ),
  );
  assert.throws(
    () =>
      parseSpec(
        '{"pages":[{"page":2,"text":"x","dimensionsMm":null,"dimensionsQuote":null}]}',
        [1],
      ),
    code('SPEC_PAGE_MISMATCH'),
  );
});
test('logs mask email and phone numbers, including raw model quotes', async (t) => {
  const { service, store, draft } = setup(t, [extraction()]);
  await service.interpret(
    draft.quoteNo,
    1,
    '회색 3개 연락처 test@example.com 010-1234-5678',
  );
  const row = store.db.prepare('SELECT input_text FROM ai_call_logs').get()!;
  assert.ok(!String(row.input_text).includes('test@example.com'));
  assert.ok(!String(row.input_text).includes('010-1234-5678'));
  assert.equal(mask('Bearer secret'), 'Bearer [MASKED]');
});
test('file SQLite adapter survives closing and reopening', (t) => {
  const tempRoot = resolve(ROOT, 'data/test-temp');
  mkdirSync(tempRoot, { recursive: true });
  const dir = mkdtempSync(join(tempRoot, 'orinu-ai-'));
  t.after(() => {
    assert.equal(resolve(dirname(dir)), tempRoot);
    assert.ok(basename(dir).startsWith('orinu-ai-'));
    rmSync(dir, { recursive: true, force: true });
  });
  const path = join(dir, 'test.sqlite');
  const first = new Store(path);
  const service = new IntakeService(first, new FakeProvider());
  const draft = service.create([files[0]]);
  service.patchItem(draft.quoteNo, 1, 1, { quantity: 5 });
  first.close();
  const second = new Store(path);
  assert.equal(second.get(draft.quoteNo).items[0].quantity, 5);
  second.close();
});
