import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import { meshAnalyses } from '../src/db/schema';
import { evaluateMeshAnalysis } from '../src/dfm/mesh-analysis-adapter';
import { sixOrientations } from './support/dfm.fixture';
import { createLocalTestDatabase } from './support/local-test-database';
import { samplePricingPolicy } from './support/pricing-policy.sample';
import { calculateLine } from '../src/pricing/pricing-engine';
import {
  featureProfile,
  featureStatus,
} from './support/dfm-measurement-status.fixture';

let context: Awaited<ReturnType<typeof createLocalTestDatabase>>;

function analysisInput() {
  return {
    id: randomUUID(),
    analysisKey: randomUUID(),
    analyzerVersion: 'storage-test',
    settingsHash: 'storage-test',
    unit: 'MM' as const,
    measuredTarget: 'ORIGINAL' as const,
    repairStatus: 'NOT_NEEDED' as const,
    bboxXMm: '40',
    bboxYMm: '20',
    bboxZMm: '30',
    volumeMm3: '1000',
    surfaceAreaMm2: '600',
    overhangRatio: '0.1',
    orientations: sixOrientations({ x: 40, y: 20, z: 30 }, 0.1).map((o) => ({
      code: o.code,
      bboxMm: {
        x: Number(o.bboxMm.x),
        y: Number(o.bboxMm.y),
        z: Number(o.bboxMm.z),
      },
      overhangRatio: Number(o.overhangRatio),
    })),
    isWatertight: true,
    isManifold: true,
    hasSelfIntersection: false,
    wallThicknessP01Mm: '1.2',
    minFeatureMm: null,
    hasEnclosedCavity: false,
    features: { volume: 1000 },
  };
}

const options = {
  verifiedFeatureProfiles: [
    {
      ...featureProfile,
      analyzerVersion: 'storage-test',
      settingsHash: 'storage-test',
    },
  ],
};
const itemContext = {
  itemNo: 1,
  materialCode: 'STD_GREY',
  fileId: randomUUID(),
  quoteItemId: randomUUID(),
  quoteRevisionId: randomUUID(),
};

describe('Jira 109 — DFM 측정 상태 DB 저장·소비', () => {
  beforeAll(async () => {
    context = await createLocalTestDatabase();
  }, 30000);
  afterAll(async () => {
    await context?.dispose();
  });

  it('0010은 기존 행과 수치를 유지하고 상태는 NULL로 둔다', async () => {
    const client = await context.pool.connect();
    try {
      await client.query('BEGIN');
      // 일회용 DB 안에서만 0010 직전 스키마와 기존 행을 구성한다.
      await client.query(
        'ALTER TABLE mesh_analyses DROP COLUMN measurement_status',
      );
      const id = randomUUID();
      await client.query(
        `INSERT INTO mesh_analyses
          (id, analysis_key, analyzer_version, settings_hash, unit,
           measured_target, repair_status, min_feature_mm, features)
         VALUES ($1, $2, 'legacy', 'legacy', 'MM', 'ORIGINAL', 'NOT_NEEDED',
           0.0031415926535897933, '{"volume":1000}')`,
        [id, randomUUID()],
      );
      await client.query(
        readFileSync(
          resolve(__dirname, '../drizzle/0010_dfm_measurement_status.sql'),
          'utf8',
        ),
      );
      const result = await client.query<{
        min_feature_mm: string;
        measurement_status: unknown;
        features: Record<string, number>;
      }>(
        'SELECT min_feature_mm, measurement_status, features FROM mesh_analyses WHERE id = $1',
        [id],
      );
      expect(result.rows).toEqual([
        {
          min_feature_mm: '0.0031415926535897933',
          measurement_status: null,
          features: { volume: 1000 },
        },
      ]);
    } finally {
      try {
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
    }
  });

  it.each([null, {}, { fixture: { note: '저장 검증용', revision: 1 } }])(
    '미확정 메타데이터 %j는 저장돼도 미측정 MIN_FEATURE를 통과시키지 않는다',
    async (measurementStatus) => {
      // JSON 왕복 확인용 데이터이며 AI 연동 상태 계약 예시가 아니다.
      const [inserted] = await context.db
        .insert(meshAnalyses)
        .values({ ...analysisInput(), measurementStatus })
        .returning();
      if (!inserted) throw new Error('분석 fixture 없음');
      const [saved] = await context.db
        .select()
        .from(meshAnalyses)
        .where(eq(meshAnalyses.id, inserted.id));
      if (!saved) throw new Error('저장한 분석 없음');
      expect(saved.measurementStatus).toEqual(measurementStatus);
      expect(saved.features).toEqual({ volume: 1000 });
      expect(saved.minFeatureMm).toBeNull();
      const result = evaluateMeshAnalysis(
        samplePricingPolicy,
        itemContext,
        saved,
      );
      expect(result.complete).toBe(false);
      expect(result.autoQuoteAllowed).toBe(false);
      expect(result.incompleteMeasurements).toContain('minFeatureMm');
      expect(result.checks.some((c) => c.ruleCode === 'MIN_FEATURE')).toBe(
        false,
      );
    },
  );

  it.each([
    {
      state: 'MEASURED' as const,
      value: '0.29999',
      complete: true,
      verdict: 'WARN',
    },
    {
      state: 'MEASURED' as const,
      value: '0.3',
      complete: true,
      verdict: 'PASS',
    },
    { state: 'MEASURED' as const, value: '0', complete: false, verdict: null },
    {
      state: 'NONE_DETECTED' as const,
      value: null,
      complete: true,
      verdict: 'PASS',
    },
    {
      state: 'NONE_DETECTED' as const,
      value: '1',
      complete: false,
      verdict: null,
    },
    { state: 'FAILED' as const, value: null, complete: false, verdict: null },
    { state: 'FAILED' as const, value: '1', complete: false, verdict: null },
    // 미세 피처는 0.3mm 미만도 WARN뿐이라 못 잰 경우도 WARN으로 끝낸다 (S15P31D110-243)
    { state: 'NOT_RUN' as const, value: null, complete: true, verdict: 'WARN' },
    { state: 'NOT_RUN' as const, value: '1', complete: false, verdict: null },
  ])(
    '$state・$value의 저장/재조회 후 판정과 원본 근거를 보존한다',
    async ({ state, value, complete, verdict }) => {
      const metadata = featureStatus(state);
      const [inserted] = await context.db
        .insert(meshAnalyses)
        .values({
          ...analysisInput(),
          minFeatureMm: value,
          measurementStatus: metadata,
        })
        .returning();
      if (!inserted) throw new Error('분석 fixture 없음');
      const [saved] = await context.db
        .select()
        .from(meshAnalyses)
        .where(eq(meshAnalyses.id, inserted.id));
      if (!saved) throw new Error('저장한 분석 없음');
      expect(saved.measurementStatus).toEqual(metadata);
      expect(saved.minFeatureMm).toBe(value);
      const result = evaluateMeshAnalysis(
        samplePricingPolicy,
        itemContext,
        saved,
        options,
      );
      expect(result).toMatchObject({
        complete,
        verdict,
        autoQuoteAllowed: complete,
      });
      const before = evaluateMeshAnalysis(
        samplePricingPolicy,
        itemContext,
        inserted,
        options,
      );
      expect(result).toEqual(before);
      const { geometry, verdict: dfmVerdict } = result;
      if (complete && geometry && dfmVerdict) {
        expect(() =>
          calculateLine(samplePricingPolicy, '2026-10-26', {
            itemNo: 1,
            materialCode: 'STD_GREY',
            geometry,
            quantity: 1,
            finishCodes: [],
            dfmVerdict,
            ragMatches: [],
          }),
        ).not.toThrow();
      }
    },
  );

  it.each([
    { wallThicknessP01Mm: '0.39999' },
    { volumeMm3: null },
    { repairStatus: 'FAILED' as const },
  ])(
    'DB에서 읽은 부재 PASS도 다른 FAIL·미완료 %j를 덮어쓰지 않는다',
    async (patch) => {
      const [saved] = await context.db
        .insert(meshAnalyses)
        .values({
          ...analysisInput(),
          ...patch,
          measurementStatus: featureStatus('NONE_DETECTED'),
        })
        .returning();
      if (!saved) throw new Error('분석 fixture 없음');
      const result = evaluateMeshAnalysis(
        samplePricingPolicy,
        itemContext,
        saved,
        options,
      );
      expect(result.autoQuoteAllowed).toBe(false);
      expect(
        result.checks.find((c) => c.ruleCode === 'MIN_FEATURE')?.verdict,
      ).toBe('PASS');
      expect(result.reviewReasons.length).toBeGreaterThan(0);
    },
  );

  it('승인 목록이 없으면 DB의 부재 주장만으로 통과시키지 않는다', async () => {
    const [saved] = await context.db
      .insert(meshAnalyses)
      .values({
        ...analysisInput(),
        measurementStatus: featureStatus('NONE_DETECTED'),
      })
      .returning();
    if (!saved) throw new Error('분석 fixture 없음');
    expect(
      evaluateMeshAnalysis(samplePricingPolicy, itemContext, saved),
    ).toMatchObject({
      complete: false,
      autoQuoteAllowed: false,
      measurementIssues: [{ code: 'UNAPPROVED_ABSENCE_PROFILE' }],
    });
  });
});
