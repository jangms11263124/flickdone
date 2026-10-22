import 'reflect-metadata';
import { deepStrictEqual, strictEqual } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { AppModule } from '../src/app.module';
import * as schema from '../src/db/schema';
import { importPolicy, toSnapshot } from '../src/db/seed/import-policy';
import { policyFileSchema } from '../src/db/seed/policy-file';
import { validatePolicy } from '../src/policy/policy-edit';
import { PolicyService } from '../src/policy/policy.service';
import { policySnapshotSchema } from '../src/policy/policy.schema';
import {
  publicFinishesResponseSchema,
  publicMaterialsResponseSchema,
} from '../src/policy/policy.controller';

const policyPath = resolve(
  __dirname,
  '../../AI/ai_mvp/assets/pricing-policy.json',
);
const policyBytes = readFileSync(policyPath);
const file = policyFileSchema.parse(JSON.parse(policyBytes.toString('utf8')));
const expected = policySnapshotSchema.parse(toSnapshot(file));

function localDatabaseUrl(): string {
  const value = process.env.DATABASE_URL;
  if (!value)
    throw new Error('DATABASE_URL이 없습니다. 루트 .env를 읽어 주세요');
  const url = new URL(value);
  if (
    process.env.NODE_ENV === 'production' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    !['postgres:', 'postgresql:'].includes(url.protocol)
  ) {
    throw new Error('이 도구는 로컬 개발 PostgreSQL에서만 사용합니다');
  }
  return value;
}

async function seed(pool: Pool) {
  validatePolicy(expected);
  const db = drizzle(pool, { schema, casing: 'snake_case' });
  return db.transaction(async (tx) => {
    // 이 도구의 동시 실행을 직렬화한다. 정책 관리 API와 병행 실행하지 않는다.
    await tx.execute(sql`select pg_advisory_xact_lock(13920261022)`);
    const versions = await tx.select().from(schema.pricingPolicies);
    if (versions.length) {
      if (versions.length !== 1 || versions[0]?.version !== expected.version) {
        throw new Error(
          '기존 정책 이력이 있습니다. 초기 정책으로 덮어쓰지 않습니다',
        );
      }
      strictEqual(versions[0].status, 'ACTIVE');
      deepStrictEqual(
        policySnapshotSchema.parse(versions[0].snapshot),
        expected,
      );
    } else {
      for (const table of [
        schema.materials,
        schema.finishes,
        schema.machineProfiles,
        schema.materialFinishes,
        schema.policySettings,
      ]) {
        const rows = await tx.select().from(table);
        strictEqual(
          rows.length,
          0,
          '부분 정책이 있습니다. 담당자 확인이 필요합니다',
        );
      }
    }
    return importPolicy(tx, file);
  });
}

// 마스터 테이블은 numeric을 문자열로 돌려주므로 스냅샷 타입에 맞춰 비교한다.
function normalizeValue(raw: unknown, expectedValue: unknown): unknown {
  if (typeof expectedValue === 'number') return Number(raw);
  if (
    Array.isArray(expectedValue) &&
    expectedValue.every((v) => typeof v === 'number') &&
    Array.isArray(raw)
  ) {
    return raw.map(Number);
  }
  return raw;
}

function compareRows(
  actual: Record<string, unknown>[],
  wanted: Record<string, unknown>[],
  omit: string[] = [],
) {
  strictEqual(actual.length, wanted.length);
  for (const row of wanted) {
    const stored = actual.find((candidate) => candidate.code === row.code);
    if (!stored) throw new Error('정책 마스터 코드가 누락되었습니다');
    for (const [key, value] of Object.entries(row)) {
      if (omit.includes(key)) continue;
      deepStrictEqual(
        normalizeValue(stored[key], value),
        value,
        `정책 필드 불일치: ${key}`,
      );
    }
  }
}

async function verify(pool: Pool) {
  const db = drizzle(pool, { schema, casing: 'snake_case' });
  const counts = await db.transaction(async (tx) => {
    await tx.execute(
      sql`set transaction isolation level repeatable read read only`,
    );
    const versions = await tx.select().from(schema.pricingPolicies);
    const active = versions.filter((row) => row.status === 'ACTIVE');
    strictEqual(active.length, 1);
    deepStrictEqual(policySnapshotSchema.parse(active[0]?.snapshot), expected);
    validatePolicy(expected);
    const materials = await tx.select().from(schema.materials);
    const finishes = await tx.select().from(schema.finishes);
    const machines = await tx.select().from(schema.machineProfiles);
    const relations = await tx.select().from(schema.materialFinishes);
    const settings = await tx.select().from(schema.policySettings);
    compareRows(materials, expected.materials, ['finishesAllowed']);
    compareRows(finishes, expected.finishes);
    compareRows(machines, expected.machineProfiles);
    deepStrictEqual(
      Object.fromEntries(settings.map((row) => [row.key, row.value])),
      expected.settings,
    );
    const actualPairs = relations.map((row) => [
      materials.find((m) => m.id === row.materialId)?.code,
      finishes.find((f) => f.id === row.finishId)?.code,
    ]);
    const expectedPairs = expected.materials.flatMap((m) =>
      m.finishesAllowed.map((finish) => [m.code, finish]),
    );
    deepStrictEqual(
      actualPairs.map((pair) => JSON.stringify(pair)).sort(),
      expectedPairs.map((pair) => JSON.stringify(pair)).sort(),
    );
    return {
      materials: materials.length,
      finishes: finishes.length,
      machineProfiles: machines.length,
      materialFinishes: relations.length,
      policySettings: settings.length,
      activePolicies: active.length,
      totalPolicyVersions: versions.length,
    };
  });

  // 실제 앱과 공개 HTTP 경로를 사용한다. 변경 요청이나 Qwen 호출은 하지 않는다.
  const app = await NestFactory.create(AppModule, { logger: false });
  try {
    app.setGlobalPrefix('api/v1');
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl();
    const policy = app.get(PolicyService);
    for (const [route, responseSchema, wanted] of [
      [
        'materials',
        publicMaterialsResponseSchema,
        await policy.publicMaterials(),
      ],
      ['finishes', publicFinishesResponseSchema, await policy.publicFinishes()],
    ] as const) {
      const response = await fetch(`${base}/api/v1/${route}`, {
        signal: AbortSignal.timeout(10000),
      });
      strictEqual(response.status, 200);
      deepStrictEqual(responseSchema.parse(await response.json()), wanted);
      strictEqual(
        wanted.items.length,
        route === 'materials' ? counts.materials : counts.finishes,
      );
    }
  } finally {
    await app.close();
  }
  return counts;
}

async function main() {
  const mode = process.argv[2];
  if (mode !== 'apply' && mode !== 'check') {
    throw new Error('실행 모드는 apply 또는 check입니다');
  }
  const pool = new Pool({
    connectionString: localDatabaseUrl(),
    connectionTimeoutMillis: 5000,
    options: '-c statement_timeout=15000',
  });
  try {
    const result = mode === 'apply' ? await seed(pool) : 'read-only';
    const counts = await verify(pool);
    console.log(
      JSON.stringify(
        {
          policyVersion: expected.version,
          policySha256: createHash('sha256').update(policyBytes).digest('hex'),
          result,
          counts,
          publicHttp: 'passed',
          policyPrerequisites: 'passed',
          qwenCalls: 0,
        },
        null,
        2,
      ),
    );
  } finally {
    await pool.end();
  }
}

void main().catch(() => {
  // DB 오류와 검증 값에 접속 정보가 포함될 수 있어 원문은 출력하지 않는다.
  console.error(
    '로컬 정책 등록·검증 실패: 접속 설정·기존 정책·스키마를 확인하세요',
  );
  process.exitCode = 1;
});
