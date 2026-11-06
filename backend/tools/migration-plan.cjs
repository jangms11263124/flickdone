const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { readMigrationFiles } = require('drizzle-orm/migrator');
const { Client } = require('pg');
const { drizzle } = require('drizzle-orm/node-postgres');
const { migrate } = require('drizzle-orm/node-postgres/migrator');

function migrationsFrom(folder) {
  const journal = JSON.parse(
    fs.readFileSync(path.join(folder, 'meta/_journal.json'), 'utf8'),
  );
  if (!Array.isArray(journal.entries))
    throw new Error('INVALID_MIGRATION_JOURNAL');
  const tags = new Set();
  let last = -1;
  for (const [index, entry] of journal.entries.entries()) {
    if (
      entry.idx !== index ||
      !/^\d{4}_[a-z0-9_]+$/.test(entry.tag) ||
      tags.has(entry.tag) ||
      !Number.isSafeInteger(entry.when) ||
      entry.when <= last
    ) {
      throw new Error('INVALID_MIGRATION_JOURNAL');
    }
    tags.add(entry.tag);
    last = entry.when;
  }
  return readMigrationFiles({ migrationsFolder: folder }).map(
    (entry, index) => ({
      tag: journal.entries[index].tag,
      when: entry.folderMillis,
      hash: entry.hash,
      sql: entry.sql.join('--> statement-breakpoint'),
    }),
  );
}

function planFrom(migrations, history) {
  if (history.length > migrations.length)
    throw new Error('MIGRATION_HISTORY_DRIFT');
  for (const [index, row] of history.entries()) {
    if (
      String(row.created_at) !== String(migrations[index].when) ||
      row.hash !== migrations[index].hash
    ) {
      throw new Error('MIGRATION_HISTORY_DRIFT');
    }
  }
  const manifest = migrations.map(({ tag, when, hash }) => ({
    tag,
    when,
    hash,
  }));
  const approvalHash = createHash('sha256')
    .update(JSON.stringify({ manifest, applied: history.length }))
    .digest('hex');
  return {
    version: 1,
    approvalHash,
    applied: history.length,
    total: migrations.length,
    pending: migrations.slice(history.length),
  };
}

async function readHistory(client) {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const found = await client.query(
      "SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS present",
    );
    const history = found.rows[0].present
      ? (
          await client.query(
            'SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at, id',
          )
        ).rows
      : [];
    await client.query('COMMIT');
    return history;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

async function applyApproved(migrations, client, approvalHash, execute) {
  const lock = await client.query(
    'SELECT pg_try_advisory_lock(1712026) AS locked',
  );
  if (!lock.rows[0].locked) throw new Error('MIGRATION_LOCK_BUSY');
  try {
    const plan = planFrom(migrations, await readHistory(client));
    if (plan.approvalHash !== approvalHash)
      throw new Error('MIGRATION_PLAN_CHANGED');
    if (plan.pending.length) await execute();
    const completed = planFrom(migrations, await readHistory(client));
    if (completed.pending.length) throw new Error('MIGRATION_NOT_COMPLETE');
    return completed;
  } finally {
    await client.query('SELECT pg_advisory_unlock(1712026)');
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (
    args.length &&
    (args.length !== 2 ||
      args[0] !== '--apply' ||
      !/^[0-9a-f]{64}$/.test(args[1]))
  ) {
    throw new Error('INVALID_MIGRATION_APPROVAL');
  }
  if (!process.env.DATABASE_URL) throw new Error('MISSING_DATABASE_URL');
  const folder = path.join(__dirname, '../drizzle');
  const migrations = migrationsFrom(folder);
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 10000,
    statement_timeout: args.length ? 300000 : 10000,
    query_timeout: args.length ? 310000 : 15000,
  });
  try {
    await client.connect();
    const result = args.length
      ? await applyApproved(migrations, client, args[1], () =>
          migrate(drizzle(client), { migrationsFolder: folder }),
        )
      : planFrom(migrations, await readHistory(client));
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    const known = [
      'INVALID_MIGRATION_JOURNAL',
      'MIGRATION_HISTORY_DRIFT',
      'MISSING_DATABASE_URL',
      'INVALID_MIGRATION_APPROVAL',
      'MIGRATION_LOCK_BUSY',
      'MIGRATION_PLAN_CHANGED',
      'MIGRATION_NOT_COMPLETE',
    ];
    process.stderr.write(
      `${known.includes(error.message) ? error.message : 'MIGRATION_INSPECTION_FAILED'}\n`,
    );
    process.exitCode = 1;
  });
}

module.exports = { migrationsFrom, planFrom, readHistory, applyApproved };
