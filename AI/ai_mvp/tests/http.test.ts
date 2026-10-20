import { test } from 'node:test';
import type { Draft } from '../src/contracts.js';
import assert from 'node:assert/strict';
import { makeServer, demoFiles } from '../src/http.js';
import { IntakeService } from '../src/service.js';
import { Store } from '../src/store.js';
import { FakeProvider, extraction, rawItem } from './helpers.js';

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
