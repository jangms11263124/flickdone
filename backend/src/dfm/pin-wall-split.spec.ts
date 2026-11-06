import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { samplePricingPolicy } from '../../test/support/pricing-policy.sample';
import {
  evaluateMeshAnalysis,
  type DfmAnalysisRecord,
} from './mesh-analysis-adapter';

// S15P31D110-265: 실제 워커(0.2.4)가 기업 더미 미세 핀 SHP-081을 분석한 결과를
// DB 행과 같은 모양으로 옮겨 BE 판정까지 이어 본다. BE 판정 코드는 바꾸지 않았다.
const sample = join(__dirname, '../../../docs/ai/samples/265-fine-pin');
type WorkerResult = {
  analyzerVersion: string;
  measuredTarget: DfmAnalysisRecord['measuredTarget'];
  repairStatus: DfmAnalysisRecord['repairStatus'];
  outputPath: string | null;
  bboxMm: { x: number; y: number; z: number };
  orientations: {
    code: string;
    bboxMm: { x: number; y: number; z: number };
    overhangRatio: number;
  }[];
  volumeMm3: number;
  surfaceAreaMm2: number;
  overhangRatio: number;
  isWatertight: boolean;
  isManifold: boolean;
  hasSelfIntersection: boolean;
  hasEnclosedCavity: boolean;
  wallThicknessP01Mm: number | null;
  wallLocalMinMm: number | null;
  minFeatureMm: number | null;
  measurementStatus: Record<string, unknown>;
};
const result = JSON.parse(
  readFileSync(join(sample, 'result.json'), 'utf8'),
) as WorkerResult;
const manifest = JSON.parse(
  readFileSync(join(sample, 'manifest.json'), 'utf8'),
) as { expectedOverallDfm: string; analyzerVersion: string };

const text = (value: number | null) => (value === null ? null : String(value));
const row = (patch: Partial<DfmAnalysisRecord> = {}): DfmAnalysisRecord => ({
  id: 'analysis-265',
  analysisKey: 'key-265',
  analyzerVersion: result.analyzerVersion,
  settingsHash: 'hash-265',
  unit: 'MM',
  measuredTarget: result.measuredTarget,
  repairStatus: result.repairStatus,
  outputStorageKey: result.outputPath,
  bboxXMm: String(result.bboxMm.x),
  bboxYMm: String(result.bboxMm.y),
  bboxZMm: String(result.bboxMm.z),
  volumeMm3: String(result.volumeMm3),
  surfaceAreaMm2: String(result.surfaceAreaMm2),
  orientations: result.orientations,
  overhangRatio: String(result.overhangRatio),
  isWatertight: result.isWatertight,
  isManifold: result.isManifold,
  hasSelfIntersection: result.hasSelfIntersection,
  wallThicknessP01Mm: text(result.wallThicknessP01Mm),
  wallLocalMinMm: text(result.wallLocalMinMm),
  minFeatureMm: text(result.minFeatureMm),
  hasEnclosedCavity: result.hasEnclosedCavity,
  measurementStatus: result.measurementStatus,
  ...patch,
});
const item = {
  itemNo: 1,
  materialCode: 'STD_GREY',
  fileId: 'file-265',
  quoteItemId: 'item-265',
  quoteRevisionId: 'revision-265',
};
const rule = (
  evaluated: ReturnType<typeof evaluateMeshAnalysis>,
  code: string,
) => evaluated.checks.find((c) => c.ruleCode === code);

describe('S15P31D110-265 미세 핀 실제 워커 결과 → BE DFM 판정', () => {
  it('양 끝이 붙은 0.3mm 막대를 벽에 남기면 FAIL·검토를 유지한다', () => {
    // AI test_bridge_attached_at_both_ends_stays_a_wall의 측정값을 소비한다.
    const evaluated = evaluateMeshAnalysis(
      samplePricingPolicy,
      item,
      row({ wallThicknessP01Mm: '0.3', wallLocalMinMm: '0.3' }),
    );
    expect(evaluated).toMatchObject({
      verdict: 'FAIL',
      autoQuoteAllowed: false,
      reviewReasons: ['DFM_FAIL'],
    });
  });

  it('핀을 뺀 벽 두께와 미세 피처 미측정으로 정답 WARN·자동 견적이 된다', () => {
    expect(manifest.analyzerVersion).toBe('0.2.4');
    const evaluated = evaluateMeshAnalysis(samplePricingPolicy, item, row());
    expect(evaluated).toMatchObject({
      verdict: manifest.expectedOverallDfm,
      complete: true,
      autoQuoteAllowed: true,
      reviewReasons: [],
    });
    expect(rule(evaluated, 'MIN_WALL')?.verdict).toBe('PASS');
    expect(rule(evaluated, 'MIN_FEATURE')?.verdict).toBe('WARN');
  });

  it('핀을 벽으로 재던 0.2.3 값(0.145mm)이면 FAIL·운영자 검토였다', () => {
    const evaluated = evaluateMeshAnalysis(
      samplePricingPolicy,
      item,
      row({ wallThicknessP01Mm: '0.145', wallLocalMinMm: '0.145' }),
    );
    expect(evaluated).toMatchObject({
      verdict: 'FAIL',
      autoQuoteAllowed: false,
      reviewReasons: ['DFM_FAIL'],
    });
    expect(rule(evaluated, 'MIN_WALL')?.verdict).toBe('FAIL');
  });
});
