import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { samplePricingPolicy } from '../../test/support/pricing-policy.sample';
import {
  evaluateMeshAnalysis,
  type DfmAnalysisRecord,
} from './mesh-analysis-adapter';
import { waivesAck } from './dfm-rules';
import { calculateQuote } from '../pricing/pricing-engine';

type Sample = {
  id: string;
  material: string;
  expectedVolumeCm3: number;
  analysis: DfmAnalysisRecord;
};
const samples = JSON.parse(
  readFileSync(
    resolve(
      __dirname,
      '../../../docs/ai/samples/440-sealed-cavity/results.json',
    ),
    'utf8',
  ),
) as Sample[];
const policy = structuredClone(samplePricingPolicy);
const baseMaterial = policy.materials[0];
if (!baseMaterial) throw new Error('sample policy requires a material');
for (const code of ['TOUGH_2000', 'DURABLE']) {
  policy.materials.push({ ...baseMaterial, code, minWallMm: 0.8 });
}
const evaluate = (sample: Sample) =>
  evaluateMeshAnalysis(
    policy,
    {
      itemNo: 1,
      materialCode: sample.material,
      fileId: sample.id,
      quoteItemId: 'item-1',
      quoteRevisionId: null,
    },
    sample.analysis,
  );

describe('440 실제 밀폐 공동 측정 → BE 소비', () => {
  it.each(samples)('$id 부피·벽은 완전하고 밀폐 공동은 WARN이다', (sample) => {
    const result = evaluate(sample);
    expect(result.complete).toBe(true);
    expect(result.canCalculate).toBe(true);
    expect(result.verdict).toBe('WARN');
    // 현행 WARN만으로는 운영자 검토에 보내지 않는다. 변경의 고객 영향을 명시한다.
    expect(result.autoQuoteAllowed).toBe(true);
    expect(result.reviewReasons).toEqual([]);
    const cavity = result.checks.find((c) => c.ruleCode === 'ENCLOSED_CAVITY');
    if (!cavity) throw new Error('sealed cavity check required');
    expect(cavity.verdict).toBe('WARN');
    expect(waivesAck(cavity)).toBe(false);
    expect(Number(sample.analysis.wallLocalMinMm)).toBeCloseTo(2, 2);
    expect(
      Math.abs(
        Number(sample.analysis.volumeMm3) / 1000 - sample.expectedVolumeCm3,
      ),
    ).toBeLessThan(0.0005);
  });

  it.each(samples)(
    '$id 현행 가격은 공동을 뺀 부피로 계산하며 공동만으로 검토하지 않는다',
    (sample) => {
      const dfm = evaluate(sample);
      if (!dfm.geometry || !dfm.verdict)
        throw new Error('complete geometry required');
      const material = policy.materials.find((m) => m.code === sample.material);
      if (!material) throw new Error('sample material required');
      const quote = calculateQuote(policy, {
        quoteDate: '2026-11-17',
        requestedDueDate: null,
        items: [
          {
            itemNo: 1,
            materialCode: sample.material,
            quantity: 1,
            finishCodes: [],
            geometry: dfm.geometry,
            dfmVerdict: dfm.verdict,
            ragMatches: [],
          },
        ],
      });
      const line = quote.lines[0];
      if (!line) throw new Error('calculated line required');
      expect(line.dfmVerdict).toBe('WARN');
      expect(quote.reviewReasons).toEqual([]);
      // 독립적인 CSV 정답에 서포트 비율만 적용한다. 갇힌 액체의 별도 가산은 현행에 없다.
      expect(line.resinPerUnitMm3).toBeCloseTo(
        sample.expectedVolumeCm3 * 1000 * (1 + material.supportFactor),
        0,
      );
      expect(line.materialCostBeforeRag).toBeCloseTo(
        sample.expectedVolumeCm3 *
          (1 + material.supportFactor) *
          material.pricePerCm3Krw,
        0,
      );
    },
  );

  const dataset = process.env.AI440_DATASET;
  (dataset ? it : it.skip)('100종의 BE 결과도 나머지 96종에서 동일하다', () => {
    if (!dataset) throw new Error('dataset required');
    const data = JSON.parse(readFileSync(dataset, 'utf8')) as {
      baseline: Sample[];
      candidate: Sample[];
    };
    const changed = new Set(samples.map((s) => s.id));
    const baseline = new Map(
      data.baseline.map((sample) => [sample.id, sample]),
    );
    const rows = data.candidate.map((sample) => {
      const previous = baseline.get(sample.id);
      if (!previous) throw new Error(`baseline missing: ${sample.id}`);
      const before = evaluate(previous);
      const after = evaluate(sample);
      if (!changed.has(sample.id)) {
        expect({ ...after, source: null }).toEqual({ ...before, source: null });
      }
      return {
        id: sample.id,
        before: before.verdict,
        after: after.verdict,
        complete: after.complete,
        reviewReasons: after.reviewReasons,
      };
    });
    expect(rows).toHaveLength(100);
    if (process.env.AI440_REPORT)
      writeFileSync(process.env.AI440_REPORT, JSON.stringify(rows, null, 2));
  });
});
