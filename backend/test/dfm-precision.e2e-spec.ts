import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import { eq } from 'drizzle-orm';
import * as s from '../src/db/schema';
import { evaluateMeshAnalysis } from '../src/dfm/mesh-analysis-adapter';
import { createLocalTestDatabase } from './support/local-test-database';
import { createOrderFixture } from './support/order-creation.fixture';
import { sixOrientations } from './support/dfm.fixture';
import { samplePricingPolicy } from './support/pricing-policy.sample';

let context: Awaited<ReturnType<typeof createLocalTestDatabase>>;
const bbox = { x: 40, y: 20, z: 30 };

describe('Jira 109 — 0007 측정·판정 정밀도 실제 PostgreSQL 왕복', () => {
  beforeAll(async () => {
    context = await createLocalTestDatabase();
  }, 30000);
  afterAll(async () => {
    await context?.dispose();
  });

  it.each([
    {
      field: 'wallThicknessP01Mm',
      value: '0.3999',
      rule: 'MIN_WALL',
      verdict: 'FAIL',
    },
    {
      field: 'minFeatureMm',
      value: '0.29999',
      rule: 'MIN_FEATURE',
      verdict: 'WARN',
    },
    {
      field: 'overhangRatio',
      value: '0.30001',
      rule: 'OVERHANG',
      verdict: 'WARN',
    },
  ] as const)(
    '$field=$value 저장 후에도 $verdict를 유지한다',
    async ({ field, value, rule, verdict }) => {
      const f = await createOrderFixture(context.db);
      const item = f.revisionItems[0];
      if (!item) throw new Error('fixture 없음');
      const ratio = field === 'overhangRatio' ? Number(value) : 0.1;
      const [analysis] = await context.db
        .insert(s.meshAnalyses)
        .values({
          id: randomUUID(),
          analysisKey: randomUUID(),
          analyzerVersion: 'precision-test',
          settingsHash: 'same-settings',
          unit: 'MM',
          measuredTarget: 'ORIGINAL',
          repairStatus: 'NOT_NEEDED',
          bboxXMm: '40',
          bboxYMm: '20',
          bboxZMm: '30',
          volumeMm3: '1000',
          surfaceAreaMm2: '600',
          overhangRatio: '0.1',
          orientations: sixOrientations(bbox, ratio).map((o) => ({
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
          minFeatureMm: '1',
          hasEnclosedCavity: false,
          [field]: value,
        })
        .returning();
      if (!analysis) throw new Error('fixture 분석 없음');
      expect(new Decimal(analysis[field] ?? 'NaN').eq(value)).toBe(true);
      const result = evaluateMeshAnalysis(
        samplePricingPolicy,
        {
          itemNo: item.itemNo,
          materialCode: 'STD_GREY',
          fileId: item.fileId,
          quoteItemId: item.quoteItemId,
          quoteRevisionId: item.quoteRevisionId,
        },
        analysis,
      );
      const selected = result.checks.find((c) => c.ruleCode === rule);
      expect(selected?.verdict).toBe(verdict);
      expect(result.complete).toBe(true);
      const results = result.checks.map((c) => ({
        id: randomUUID(),
        quoteRevisionItemId: item.id,
        ruleCode: c.ruleCode,
        verdict: c.verdict,
        measuredValue: c.rawMeasured,
        threshold: c.threshold === null ? null : String(c.threshold),
        explanation: c.explanation,
        explanationSource: 'DEFAULT' as const,
      }));
      await context.db.insert(s.dfmResults).values(results);
      const saved = await context.db
        .select()
        .from(s.dfmResults)
        .where(eq(s.dfmResults.quoteRevisionItemId, item.id));
      const check = saved.find((c) => c.ruleCode === rule);
      expect(check?.verdict).toBe(verdict);
      expect(new Decimal(check?.measuredValue ?? 'NaN').eq(value)).toBe(true);
    },
  );

  it('장비 경계를 넘는 bbox 소수부도 저장 중 잃지 않는다', async () => {
    const result = await context.pool.query<{ size: string }>(
      'SELECT 200.0004::numeric(30,18)::text AS size',
    );
    expect(new Decimal(result.rows[0]?.size ?? 'NaN').gt(200)).toBe(true);
    const columns = await context.pool.query<{
      column_name: string;
      numeric_scale: number;
    }>(
      "SELECT column_name, numeric_scale FROM information_schema.columns WHERE table_name = 'mesh_analyses' AND column_name IN ('bbox_x_mm', 'bbox_y_mm', 'bbox_z_mm')",
    );
    expect(columns.rows).toHaveLength(3);
    expect(columns.rows.every((row) => row.numeric_scale === 18)).toBe(true);
  });

  it('기존에 반올림된 값은 타입 확대만으로 복원되지 않으므로 재분석이 필요하다', async () => {
    const r = await context.pool.query<{ prior: string }>(
      'SELECT (0.3999::numeric(8,3))::numeric(30,18)::text AS prior',
    );
    expect(new Decimal(r.rows[0]?.prior ?? 'NaN').eq('0.400')).toBe(true);
  });
});
