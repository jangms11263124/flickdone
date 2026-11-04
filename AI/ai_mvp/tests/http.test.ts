import { test } from 'node:test';
import type { Draft } from '../src/contracts.js';
import assert from 'node:assert/strict';
import { makeServer, demoFiles } from '../src/http.js';
import { IntakeService } from '../src/service.js';
import { Store } from '../src/store.js';
import { FakeProvider, extraction, rawItem } from './helpers.js';

test('HTTP dispatch keeps validation precedence and rejects invalid requests without changing a draft', async (t) => {
  const store = new Store(':memory:');
  const provider = new FakeProvider();
  const service = new IntakeService(store, provider);
  const draft = service.create([demoFiles[0]]);
  const server = makeServer(service);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(async () => {
    await new Promise<void>((done) => server.close(() => done()));
    store.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const root = `http://127.0.0.1:${address.port}/api/v1/quotes/${draft.quoteNo}`;
  const cases = [
    [
      'POST',
      'interpret',
      { text: '회색', answerQuestionIds: [1] },
      400,
      'VALIDATION_FAILED',
    ],
    ['POST', 'apply-suggestion', {}, 400, 'VALIDATION_FAILED'],
    [
      'POST',
      'apply-suggestion',
      { interpretationId: 'old' },
      409,
      'SUGGESTION_STALE',
    ],
    [
      'POST',
      'candidates/missing/bind',
      { fileId: 'unknown' },
      400,
      'FILE_NOT_ATTACHED',
    ],
    [
      'POST',
      'candidates/missing/bind',
      { fileId: demoFiles[0].fileId, targetItemNo: 0 },
      400,
      'FILE_NOT_ATTACHED',
    ],
    ['POST', 'conflicts/missing/resolve', {}, 400, 'OPTION_INVALID'],
    ['PATCH', 'items/1', { options: [] }, 400, 'VALIDATION_FAILED'],
    ['POST', 'items', {}, 400, 'VALIDATION_FAILED'],
    ['DELETE', 'items/99', {}, 404, 'NOT_FOUND'],
    ['PATCH', '', { requestedDueDate: 1 }, 400, 'VALIDATION_FAILED'],
    ['POST', 'spec', {}, 400, 'VALIDATION_FAILED'],
    // A stale upload must be rejected before attempting to parse invalid PDF data.
    [
      'POST',
      'spec',
      { baseDraftVersion: 2, fileName: 'broken.pdf', dataBase64: 'invalid' },
      409,
      'DRAFT_VERSION_CHANGED',
    ],
    ['POST', 'unknown', {}, 404, 'NOT_FOUND'],
    ['POST', 'unknown', { baseDraftVersion: 0 }, 400, 'VALIDATION_FAILED'],
  ] as const;
  for (const [method, action, input, status, code] of cases) {
    const response = await fetch(root + (action ? `/${action}` : ''), {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseDraftVersion: 1, ...input }),
    });
    assert.equal(response.status, status, `${method} ${action}`);
    assert.deepEqual((await response.json()).error.code, code);
    assert.deepEqual(store.get(draft.quoteNo), draft);
  }
  assert.equal(provider.calls, 0);
});

test('HTTP flow: create → interpret → accept → manual edit → reload', async (t) => {
  const store = new Store(':memory:');
  const provider = new FakeProvider([
    JSON.stringify(extraction([rawItem({ file_ref: demoFiles[0].fileId })])),
  ]);
  const server = makeServer(new IntakeService(store, provider));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const api = async (
    path: string,
    method = 'GET',
    data?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const response = await fetch(base + '/api/v1' + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    return { status: response.status, body: (await response.json()) as Draft };
  };
  const created = await api('/quotes', 'POST', {
    items: [{ fileId: demoFiles[0].fileId }],
  });
  assert.equal(created.status, 201);
  const path = '/quotes/' + created.body.quoteNo;
  let result = await api(path + '/interpret', 'POST', {
    baseDraftVersion: 1,
    text: '회색 3개',
  });
  assert.equal(result.status, 200);
  result = await api(path + '/apply-suggestion', 'POST', {
    baseDraftVersion: result.body.draftVersion,
    interpretationId: result.body.pending!.interpretationId,
  });
  assert.equal(result.status, 200);
  result = await api(path + '/items/1', 'PATCH', {
    baseDraftVersion: result.body.draftVersion,
    options: { quantity: 5 },
  });
  assert.equal(result.status, 200);
  const loaded = await api(path);
  assert.equal(loaded.body.items[0].quantity, 5);
  const stale = await api(path + '/items/1', 'PATCH', {
    baseDraftVersion: 1,
    options: { quantity: 8 },
  });
  assert.equal(stale.status, 409);
  const injection = await api(
    path,
    'PATCH',
    { baseDraftVersion: result.body.draftVersion, requestedDueDate: null },
    { Origin: 'https://example.com' },
  );
  assert.equal(injection.status, 403);
  const invalid = await api('/quotes', 'POST', {
    items: [{ fileId: 'unowned-file' }],
  });
  assert.equal(invalid.status, 400);
  assert.equal((await fetch(base + '/')).status, 200);
});

test('HTTP: fileless proposal → explicit file binding → conflict choice → customer acceptance → reload', async (t) => {
  const store = new Store(':memory:');
  const provider = new FakeProvider([
    JSON.stringify(
      extraction([
        rawItem({
          line_ref: 'NEW-1',
          file_ref: null,
          quantity: 2,
          raw_fields: {
            material: '회색',
            quantity: '2개',
            finishes: null,
            due: null,
          },
        }),
      ]),
    ),
    JSON.stringify(
      extraction([
        rawItem({
          file_ref: demoFiles[1].fileId,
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
    ),
  ]);
  const server = makeServer(new IntakeService(store, provider));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(async () => {
    await new Promise<void>((done) => server.close(() => done()));
    store.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const root = `http://127.0.0.1:${address.port}/api/v1`;
  async function request(
    path: string,
    data?: Record<string, unknown>,
    method = data ? 'POST' : 'GET',
  ) {
    return fetch(root + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: data ? JSON.stringify(data) : undefined,
    });
  }
  let response = await request('/quotes', { items: [] });
  assert.equal(response.status, 201);
  let draft = (await response.json()) as Draft;
  const path = `/quotes/${draft.quoteNo}`;
  draft = (await (
    await request(path + '/interpret', {
      baseDraftVersion: draft.draftVersion,
      text: '회색 2개',
    })
  ).json()) as Draft;
  draft = (await (
    await request(path + '/apply-suggestion', {
      baseDraftVersion: draft.draftVersion,
      interpretationId: draft.pending!.interpretationId,
    })
  ).json()) as Draft;
  const candidateId = draft.unboundCandidates[0].candidateId;
  response = await request(path + `/candidates/${candidateId}/bind`, {
    baseDraftVersion: draft.draftVersion,
    fileId: 'unowned-file',
  });
  assert.equal(response.status, 400);
  response = await request(path + `/candidates/${candidateId}/bind`, {
    baseDraftVersion: draft.draftVersion,
    fileId: demoFiles[1].fileId,
  });
  assert.equal(response.status, 200);
  draft = (await response.json()) as Draft;
  assert.equal(draft.items[0].quantity, 2);
  assert.equal(draft.items[0].fileId, demoFiles[1].fileId);
  draft = (await (
    await request(
      path + '/items/1',
      {
        baseDraftVersion: draft.draftVersion,
        options: { finishCodes: ['PAINTING'] },
      },
      'PATCH',
    )
  ).json()) as Draft;
  draft = (await (
    await request(path + '/interpret', {
      baseDraftVersion: draft.draftVersion,
      text: '투명으로 변경',
    })
  ).json()) as Draft;
  const conflictId = draft.conflicts[0].conflictId;
  draft = (await (
    await request(path + `/conflicts/${conflictId}/resolve`, {
      baseDraftVersion: draft.draftVersion,
      optionId: 'USE_REQUESTED_MATERIAL',
    })
  ).json()) as Draft;
  assert.equal(draft.items[0].materialCode, 'STD_GREY');
  const accepted = (await (
    await request(path + '/apply-suggestion', {
      baseDraftVersion: draft.draftVersion,
      interpretationId: draft.pending!.interpretationId,
    })
  ).json()) as Draft;
  const loaded = (await (await request(path)).json()) as Draft;
  assert.deepEqual(loaded, accepted);
  assert.equal(loaded.items[0].materialCode, 'CLEAR');
  assert.deepEqual(loaded.items[0].finishCodes, []);
  assert.equal(loaded.items[0].quantity, 2);
  assert.equal(loaded.intakeStatus, 'READY_FOR_ESTIMATE');
  assert.equal(provider.calls, 2);
});
