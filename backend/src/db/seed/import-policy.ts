/**
 * 더미 정책 파일을 첫 정책 버전으로 넣는다 (ERD 8장: 마스터 테이블 + policy_settings + pricing_policies ACTIVE 1개).
 *
 *   pnpm --filter backend db:seed <pricing_policy.json 경로>
 *
 * 같은 policy_version이 이미 있으면 아무것도 바꾸지 않는다. 전부 한 트랜잭션.
 */
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from '../schema';
import {
  buildPolicySettings,
  policyFileSchema,
  type PolicyFile,
} from './policy-file';

type Tx = Parameters<
  Parameters<ReturnType<typeof drizzle>['transaction']>[0]
>[0];

type FinishSnapshot = {
  code: string;
  name: string;
  required: boolean;
  pricingType: 'PER_ITEM' | 'PER_SURFACE';
  baseKrw: number;
  krwPerCm2: number;
  overhangMultiplier: number;
  leadTimeAddDays: number;
  active: boolean;
};

/** 테이블 형식(초·대문자 enum)으로 바꾼 스냅샷. 정책 편집·재현 때 이 형식을 쓴다 */
export function toSnapshot(file: PolicyFile) {
  return {
    version: file.policy_version,
    machineProfiles: file.machine_profiles.map((m) => ({
      code: m.code,
      name: m.name,
      buildXMm: m.build_volume_mm.x,
      buildYMm: m.build_volume_mm.y,
      buildZMm: m.build_volume_mm.z,
      setupSeconds: Math.round(m.setup_minutes * 60),
      hourlyRateKrw: m.hourly_rate_krw,
      layerHeightsMm: m.layer_heights_mm,
      defaultLayerHeightMm: m.default_layer_height_mm,
      active: true,
    })),
    materials: file.materials.map((m) => ({
      code: m.code,
      name: m.name,
      pricePerCm3Krw: m.price_per_cm3_krw,
      densityGCm3: m.density_g_cm3,
      supportFactor: m.support_factor,
      minWallMm: m.min_wall_mm,
      // 키를 DB numeric(4,2)가 돌려주는 문자열('0.10')과 같게 → layer_height_mm 값으로 바로 찾음
      secPerLayer: Object.fromEntries(
        Object.entries(m.sec_per_layer).map(([k, v]) => [
          Number(k).toFixed(2),
          v,
        ]),
      ),
      finishesAllowed: m.finishes_allowed,
      active: m.active,
    })),
    finishes: file.finishes.map((f): FinishSnapshot => ({
      code: f.code,
      name: f.name,
      required: f.required,
      pricingType: f.pricing.type === 'per_item' ? 'PER_ITEM' : 'PER_SURFACE',
      baseKrw: f.pricing.type === 'per_item' ? f.pricing.base_krw : 0,
      krwPerCm2: f.pricing.type === 'per_surface' ? f.pricing.krw_per_cm2 : 0,
      overhangMultiplier:
        f.pricing.type === 'per_surface'
          ? (f.pricing.overhang_multiplier ?? 1)
          : 1,
      leadTimeAddDays: f.lead_time_add_days ?? 0,
      active: true,
    })),
    settings: buildPolicySettings(file),
  } as const;
}

export async function importPolicy(
  tx: Tx,
  file: PolicyFile,
): Promise<'inserted' | 'skipped'> {
  const existing = await tx
    .select({ id: schema.pricingPolicies.id })
    .from(schema.pricingPolicies)
    .where(eq(schema.pricingPolicies.version, file.policy_version));
  if (existing.length > 0) return 'skipped';

  const snap = toSnapshot(file);

  // 마스터: code 기준 upsert (정책을 다시 넣어도 id가 바뀌지 않음)
  for (const m of snap.machineProfiles) {
    await tx
      .insert(schema.machineProfiles)
      .values({
        id: randomUUID(),
        ...m,
        layerHeightsMm: m.layerHeightsMm.map(String),
        defaultLayerHeightMm: String(m.defaultLayerHeightMm),
      })
      .onConflictDoUpdate({
        target: schema.machineProfiles.code,
        set: {
          name: m.name,
          buildXMm: m.buildXMm,
          buildYMm: m.buildYMm,
          buildZMm: m.buildZMm,
          setupSeconds: m.setupSeconds,
          hourlyRateKrw: m.hourlyRateKrw,
          layerHeightsMm: m.layerHeightsMm.map(String),
          defaultLayerHeightMm: String(m.defaultLayerHeightMm),
          active: m.active,
        },
      });
  }
  for (const f of snap.finishes) {
    await tx
      .insert(schema.finishes)
      .values({
        id: randomUUID(),
        ...f,
        overhangMultiplier: String(f.overhangMultiplier),
      })
      .onConflictDoUpdate({
        target: schema.finishes.code,
        set: { ...f, overhangMultiplier: String(f.overhangMultiplier) },
      });
  }
  for (const m of snap.materials) {
    const { finishesAllowed, ...row } = m;
    await tx
      .insert(schema.materials)
      .values({
        id: randomUUID(),
        ...row,
        densityGCm3: String(row.densityGCm3),
        supportFactor: String(row.supportFactor),
        minWallMm: String(row.minWallMm),
      })
      .onConflictDoUpdate({
        target: schema.materials.code,
        set: {
          ...row,
          densityGCm3: String(row.densityGCm3),
          supportFactor: String(row.supportFactor),
          minWallMm: String(row.minWallMm),
        },
      });
    // 허용 후공정은 파일 내용으로 교체
    const [material] = await tx
      .select({ id: schema.materials.id })
      .from(schema.materials)
      .where(eq(schema.materials.code, m.code));
    if (!material) throw new Error(`재질 ${m.code}를 저장하지 못함`); // 바로 위 upsert 직후라 항상 있음
    await tx
      .delete(schema.materialFinishes)
      .where(eq(schema.materialFinishes.materialId, material.id));
    if (finishesAllowed.length > 0) {
      const finishRows = await tx
        .select({ id: schema.finishes.id, code: schema.finishes.code })
        .from(schema.finishes);
      const byCode = new Map(finishRows.map((r) => [r.code, r.id]));
      const missing = finishesAllowed.filter((c) => !byCode.has(c));
      if (missing.length > 0) {
        throw new Error(
          `재질 ${m.code}의 허용 후공정에 없는 코드: ${missing.join(', ')}`,
        );
      }
      await tx.insert(schema.materialFinishes).values(
        finishesAllowed.map((code) => ({
          materialId: material.id,
          finishId: byCode.get(code)!,
        })),
      );
    }
  }

  for (const [key, value] of Object.entries(snap.settings)) {
    await tx
      .insert(schema.policySettings)
      .values({ key: key as keyof typeof snap.settings, value })
      .onConflictDoUpdate({
        target: schema.policySettings.key,
        set: { value, updatedAt: sql`now()` },
      });
  }

  // 활성 정책은 최대 1개: 이전 ACTIVE를 RETIRED로 바꾸고 새 버전을 ACTIVE로 (같은 트랜잭션)
  await tx
    .update(schema.pricingPolicies)
    .set({ status: 'RETIRED' })
    .where(eq(schema.pricingPolicies.status, 'ACTIVE'));
  await tx.insert(schema.pricingPolicies).values({
    id: randomUUID(),
    version: file.policy_version,
    status: 'ACTIVE',
    snapshot: snap,
    changeNote: '더미 정책 파일 가져오기',
    effectiveFrom: file.effective_from
      ? new Date(file.effective_from)
      : new Date(),
  });
  return 'inserted';
}

async function main(): Promise<void> {
  const [path] = process.argv.slice(2).filter((a) => a !== '--'); // pnpm이 '--'를 그대로 넘기는 경우
  const url = process.env.DATABASE_URL;
  if (!path || !url) {
    console.error(
      '사용법: DATABASE_URL=... db:seed -- <pricing_policy.json 경로>',
    );
    process.exitCode = 2;
    return;
  }
  const file = policyFileSchema.parse(JSON.parse(readFileSync(path, 'utf-8')));
  const pool = new Pool({ connectionString: url });
  try {
    const db = drizzle(pool, { schema, casing: 'snake_case' });
    const result = await db.transaction((tx) => importPolicy(tx, file));
    console.log(`정책 ${file.policy_version}: ${result}`);
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  void main();
}
