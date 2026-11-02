import Decimal from 'decimal.js';
import { samplePricingPolicy } from '../../test/support/pricing-policy.sample';
import { calculateLine } from '../pricing/pricing-engine';
import { sixOrientations } from '../../test/support/dfm.fixture';
import { wallStatus } from '../../test/support/dfm-measurement-status.fixture';
import {
  evaluateMeshAnalysis,
  type DfmAnalysisRecord,
} from './mesh-analysis-adapter';

const item = {
  itemNo: 2,
  materialCode: 'STD_GREY',
  fileId: 'file-2',
  quoteItemId: 'item-2',
  quoteRevisionId: 'revision-2',
};
const row = (): DfmAnalysisRecord => ({
  id: 'analysis-2',
  analysisKey: 'key-2',
  analyzerVersion: 'worker-1',
  settingsHash: 'hash-2',
  unit: 'MM',
  measuredTarget: 'ORIGINAL',
  repairStatus: 'NOT_NEEDED',
  outputStorageKey: null,
  bboxXMm: '40.000',
  bboxYMm: '20.000',
  bboxZMm: '30.000',
  volumeMm3: '1000.000',
  surfaceAreaMm2: '600.000',
  orientations: sixOrientations().map((o) => ({
    code: o.code,
    bboxMm: {
      x: Number(o.bboxMm.x),
      y: Number(o.bboxMm.y),
      z: Number(o.bboxMm.z),
    },
    overhangRatio: Number(o.overhangRatio),
  })),
  overhangRatio: '0.1000',
  isWatertight: true,
  isManifold: true,
  hasSelfIntersection: false,
  wallThicknessP01Mm: '0.600',
  wallLocalMinMm: null,
  minFeatureMm: '1.000',
  hasEnclosedCavity: false,
});

describe('mesh_analyses → DFM 내부 소비 어댑터 (DB 쓰기 없음)', () => {
  it('numeric 문자열과 파일·품목·리비전·분석·정책 출처를 대응시킨다', () => {
    const record = row();
    const before = JSON.stringify(record);
    const result = evaluateMeshAnalysis(samplePricingPolicy, item, record);
    expect(result).toMatchObject({
      verdict: 'PASS',
      complete: true,
      context: { fileId: 'file-2' },
      source: {
        fileId: 'file-2',
        quoteItemId: 'item-2',
        quoteRevisionId: 'revision-2',
        meshAnalysisId: 'analysis-2',
        analyzerVersion: 'worker-1',
        settingsHash: 'hash-2',
      },
    });
    expect(result.context).toEqual({
      fileId: item.fileId,
      quoteItemId: item.quoteItemId,
      quoteRevisionId: item.quoteRevisionId,
    });
    expect(JSON.stringify(record)).toBe(before);
  });
  it.each([
    ['0.399', 'FAIL'],
    ['0.400', 'WARN'],
    ['0.600', 'PASS'],
  ] as const)(
    '저장된 두께 %s는 %s다 (이미 반올림된 정보는 복원 불가)',
    (wallThicknessP01Mm, verdict) => {
      const result = evaluateMeshAnalysis(samplePricingPolicy, item, {
        ...row(),
        wallThicknessP01Mm,
      });
      expect(
        result.checks.find((c) => c.ruleCode === 'MIN_WALL')?.verdict,
      ).toBe(verdict);
    },
  );
  it('v2 국소 벽 두께 열을 판정에 넘긴다 (-208)', () => {
    const result = evaluateMeshAnalysis(samplePricingPolicy, item, {
      ...row(),
      wallLocalMinMm: '0.399',
      measurementStatus: wallStatus('PROBED'),
    });
    expect(result.checks.find((c) => c.ruleCode === 'MIN_WALL')).toMatchObject({
      verdict: 'FAIL',
      rawMeasured: '0.399',
    });
  });
  it('선택할 분석이 없으면 해당 품목을 보류하고 수리 실패면 FAIL을 보존한다', () => {
    expect(evaluateMeshAnalysis(samplePricingPolicy, item, null)).toMatchObject(
      {
        itemNo: 2,
        context: { fileId: 'file-2' },
        verdict: null,
        canCalculate: false,
      },
    );
    expect(
      evaluateMeshAnalysis(samplePricingPolicy, item, {
        ...row(),
        repairStatus: 'FAILED',
        volumeMm3: null,
      }),
    ).toMatchObject({
      verdict: 'FAIL',
      geometry: null,
      reviewReasons: ['ANALYSIS_FAILED', 'DFM_FAIL'],
    });
  });
  it('DB JSON 방향 코드가 미등록이면 조용히 무시하지 않는다', () => {
    const record = row();
    if (!record.orientations?.[0]) throw new Error('fixture 없음');
    record.orientations[0].code = 'UNREGISTERED';
    expect(() =>
      evaluateMeshAnalysis(samplePricingPolicy, item, record),
    ).toThrow();
  });
  it.each([0.0031415926535897933, 1e-20, Number.MIN_VALUE])(
    '작은 오버행 %s의 numeric 문자열과 JSON 수치를 같은 값으로 판정한다',
    (ratio) => {
      const record = row();
      record.overhangRatio = new Decimal(ratio).toFixed();
      record.orientations = sixOrientations(undefined, ratio).map((o) => ({
        code: o.code,
        bboxMm: {
          x: Number(o.bboxMm.x),
          y: Number(o.bboxMm.y),
          z: Number(o.bboxMm.z),
        },
        overhangRatio: ratio,
      }));
      const result = evaluateMeshAnalysis(samplePricingPolicy, item, record);
      expect(result).toMatchObject({
        complete: true,
        verdict: 'PASS',
        incompleteMeasurements: [],
      });
      expect(
        result.checks.find((c) => c.ruleCode === 'OVERHANG')?.rawMeasured,
      ).toBe(new Decimal(ratio).toString());
      const { geometry, verdict } = result;
      if (!geometry || !verdict) throw new Error('fixture 없음');
      expect(() =>
        calculateLine(samplePricingPolicy, '2026-10-23', {
          itemNo: item.itemNo,
          materialCode: item.materialCode,
          geometry,
          quantity: 1,
          finishCodes: [],
          dfmVerdict: verdict,
          ragMatches: [],
        }),
      ).not.toThrow();
    },
  );
  it.each(['ROT_X_180', 'ROT_X_90', 'ROT_X_270', 'ROT_Y_90', 'ROT_Y_270'])(
    '%s 치수가 어긋나면 예외 대신 분석 실패 근거를 반환한다',
    (code) => {
      const record = row();
      const direction = record.orientations?.find((o) => o.code === code);
      if (!direction) throw new Error('fixture 없음');
      direction.bboxMm.y += 1e-10;
      const result = evaluateMeshAnalysis(samplePricingPolicy, item, record);
      expect(result).toMatchObject({
        complete: false,
        verdict: null,
        canCalculate: false,
        autoQuoteAllowed: false,
        geometry: null,
        selectedOrientation: null,
        reviewReasons: ['ANALYSIS_FAILED'],
      });
      expect(result.incompleteMeasurements).toContain(
        'orientationDimensionsMismatch',
      );
    },
  );
  it('90도 실측의 미세한 오차도 임의 보정하지 않고 검토하며 알려진 FAIL은 보존한다', () => {
    const record = row();
    const direction = record.orientations?.find((o) => o.code === 'ROT_X_90');
    if (!direction) throw new Error('fixture 없음');
    direction.bboxMm.y = 30.000000000000004;
    record.wallThicknessP01Mm = '0.3999';
    const result = evaluateMeshAnalysis(samplePricingPolicy, item, record);
    expect(result).toMatchObject({
      verdict: 'FAIL',
      complete: false,
      reviewReasons: ['ANALYSIS_FAILED', 'DFM_FAIL'],
    });
    expect(result.incompleteMeasurements).toContain(
      'orientationDimensionsMismatch',
    );
  });
});
