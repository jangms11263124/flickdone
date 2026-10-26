import { samplePricingPolicy } from '../../test/support/pricing-policy.sample';
import { sixOrientations } from '../../test/support/dfm.fixture';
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
});
