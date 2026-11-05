const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { readMigrationFiles } = require('drizzle-orm/migrator');
const { Client } = require('pg');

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

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('MISSING_DATABASE_URL');
  const migrations = migrationsFrom(path.join(__dirname, '../drizzle'));
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 10000,
    statement_timeout: 10000,
    query_timeout: 15000,
  });
  try {
    await client.connect();
    process.stdout.write(
      `${JSON.stringify(planFrom(migrations, await readHistory(client)))}\n`,
    );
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
    ];
    process.stderr.write(
      `${known.includes(error.message) ? error.message : 'MIGRATION_INSPECTION_FAILED'}\n`,
    );
    process.exitCode = 1;
  });
}

module.exports = { migrationsFrom, planFrom, readHistory };
