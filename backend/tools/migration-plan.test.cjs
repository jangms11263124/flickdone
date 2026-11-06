const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const {
  migrationsFrom,
  planFrom,
  readHistory,
  applyApproved,
} = require('./migration-plan.cjs');

const migrations = migrationsFrom(path.join(__dirname, '../drizzle'));
const history = migrations.map(({ hash, when }) => ({
  hash,
  created_at: String(when),
}));

test('actual journal matches Drizzle hashes; unapplied SQL is included for review', () => {
  const plan = planFrom(migrations, history.slice(0, -1));
  assert.equal(plan.pending.length, 1);
  assert.equal(plan.pending[0].tag, migrations.at(-1).tag);
  assert.ok(plan.pending[0].sql.length > 0);
  assert.match(plan.approvalHash, /^[0-9a-f]{64}$/);
});

function approvalFixture(rows = history.slice(0, -1), locked = true) {
  const fixture = { rows, statements: [] };
  fixture.client = {
    query: async (sql) => {
      fixture.statements.push(sql);
      if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked }] };
      if (sql.includes('to_regclass')) return { rows: [{ present: true }] };
      if (sql.startsWith('SELECT hash')) return { rows: fixture.rows };
      return { rows: [] };
    },
  };
  return fixture;
}

test('approved plan applies once under a lock and verifies completion', async () => {
  const fixture = approvalFixture();
  const hash = planFrom(migrations, fixture.rows).approvalHash;
  let executions = 0;
  const result = await applyApproved(
    migrations,
    fixture.client,
    hash,
    async () => {
      executions++;
      fixture.rows = history;
    },
  );
  assert.equal(executions, 1);
  assert.deepEqual(result.pending, []);
  assert.match(fixture.statements.at(-1), /pg_advisory_unlock/);
});

test('stale approval and a busy lock cannot execute migrations', async () => {
  for (const locked of [true, false]) {
    const fixture = approvalFixture(history, locked);
    await assert.rejects(
      applyApproved(migrations, fixture.client, 'outdated', async () =>
        assert.fail('must not execute'),
      ),
      locked ? /MIGRATION_PLAN_CHANGED/ : /MIGRATION_LOCK_BUSY/,
    );
    assert.equal(
      fixture.statements.some((sql) => sql.includes('pg_advisory_unlock')),
      locked,
    );
  }
});

test('failed or incomplete migrations release their lock and fail deployment', async () => {
  for (const fail of [true, false]) {
    const fixture = approvalFixture();
    await assert.rejects(
      applyApproved(
        migrations,
        fixture.client,
        planFrom(migrations, fixture.rows).approvalHash,
        async () => {
          if (fail) throw new Error('fixture apply failure');
        },
      ),
      fail ? /fixture apply failure/ : /MIGRATION_NOT_COMPLETE/,
    );
    assert.match(fixture.statements.at(-1), /pg_advisory_unlock/);
  }
});

test('fully applied history does not rerun SQL', async () => {
  const fixture = approvalFixture(history);
  await applyApproved(
    migrations,
    fixture.client,
    planFrom(migrations, history).approvalHash,
    async () => assert.fail('must not rerun'),
  );
});

test('fully applied DB needs no approval; empty DB needs all migrations', () => {
  assert.deepEqual(planFrom(migrations, history).pending, []);
  assert.equal(planFrom(migrations, []).pending.length, migrations.length);
});

test('modified, unknown or reordered DB history is rejected', () => {
  assert.throws(
    () => planFrom(migrations, [{ ...history[0], hash: 'changed' }]),
    /MIGRATION_HISTORY_DRIFT/,
  );
  assert.throws(
    () => planFrom(migrations, [...history, history[0]]),
    /MIGRATION_HISTORY_DRIFT/,
  );
  assert.throws(
    () => planFrom(migrations, [history[1]]),
    /MIGRATION_HISTORY_DRIFT/,
  );
});

test('approval hash changes if the DB advances or pending SQL changes', () => {
  const initial = planFrom(migrations, []);
  assert.notEqual(
    initial.approvalHash,
    planFrom(migrations, history.slice(0, 1)).approvalHash,
  );
  assert.notEqual(
    initial.approvalHash,
    planFrom([{ ...migrations[0], hash: 'new' }, ...migrations.slice(1)], [])
      .approvalHash,
  );
});

test('history inspection uses a read-only transaction and does not create tables', async () => {
  const statements = [];
  const rows = await readHistory({
    query: async (sql) => {
      statements.push(sql);
      return { rows: sql.includes('to_regclass') ? [{ present: false }] : [] };
    },
  });
  assert.deepEqual(rows, []);
  assert.match(statements[0], /READ ONLY/);
  assert.equal(statements.at(-1), 'COMMIT');
  assert.ok(statements.every((sql) => !/CREATE|INSERT|ALTER|DROP/.test(sql)));
});

test('query failure rolls back without hiding the original error', async () => {
  const statements = [];
  await assert.rejects(
    readHistory({
      query: async (sql) => {
        statements.push(sql);
        if (sql.includes('to_regclass')) throw new Error('fixture query error');
        return { rows: [] };
      },
    }),
    /fixture query error/,
  );
  assert.equal(statements.at(-1), 'ROLLBACK');
});
