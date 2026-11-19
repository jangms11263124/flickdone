import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { samplePricingPolicy } from '../../test/support/pricing-policy.sample';
import {
  evaluateMeshAnalysis,
  type DfmAnalysisRecord,
} from './mesh-analysis-adapter';

// 핀·단독 막대·얇은 판의 PASS/WARN/FAIL 경계(재질 STD_GREY: 벽 0.4 FAIL·0.6 WARN, 미세 피처 0.3 WARN).
// 실제 통합 분석기(0.2.8)가 AI/mesh_measurement/tests/fixtures/pin_boundary를 분석한 결과를
// DB 행과 같은 모양으로 옮겨 BE 판정까지 이어 본다(tools/pin_boundary_cases.py analyze).
// 몸체에 붙은 가는 막대는 돌출부라 미세 피처 WARN, 몸체 없는 막대는 부품 자체라 벽으로 판정한다.
type Verdict = 'PASS' | 'WARN' | 'FAIL';
type WorkerResult = {
  analyzerVersion: string;
  measuredTarget: DfmAnalysisRecord['measuredTarget'];
  repairStatus: DfmAnalysisRecord['repairStatus'];
  bboxMm: { x: number; y: number; z: number };
  orientations: DfmAnalysisRecord['orientations'];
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
  analysisDiagnostics: {
    pinSplit: {
      state: string | null;
      p01State: string | null;
      minimumPinWidthMm: number | null;
    };
  };
};
type Case = {
  shape: string;
  sizeMm: number;
  expected: { overall: Verdict; MIN_WALL: Verdict; MIN_FEATURE: Verdict };
  result: WorkerResult;
};
const sample = JSON.parse(
  readFileSync(
    join(__dirname, '../../../docs/ai/samples/pin-boundary/results.json'),
    'utf8',
  ),
) as { analyzerVersion: string; material: string; cases: Record<string, Case> };

const text = (value: number | null) => (value === null ? null : String(value));
const toRow = (name: string, result: WorkerResult): DfmAnalysisRecord => ({
  id: `analysis-${name}`,
  analysisKey: `key-${name}`,
  analyzerVersion: result.analyzerVersion,
  settingsHash: 'hash-pin-boundary',
  unit: 'MM',
  measuredTarget: result.measuredTarget,
  repairStatus: result.repairStatus,
  outputStorageKey: null,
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
  pinSplit: result.analysisDiagnostics.pinSplit,
});
const item = {
  itemNo: 1,
  materialCode: sample.material,
  fileId: 'file-pin-boundary',
  quoteItemId: 'item-pin-boundary',
  quoteRevisionId: 'revision-pin-boundary',
};
const evaluate = (name: string, result: WorkerResult) =>
  evaluateMeshAnalysis(samplePricingPolicy, item, toRow(name, result));
const rule = (evaluated: ReturnType<typeof evaluate>, code: string) =>
  evaluated.checks.find((c) => c.ruleCode === code)?.verdict;

describe('핀·단독 막대·얇은 판 경계 → BE DFM 판정 (분석기 0.2.8)', () => {
  it('분석 결과는 0.2.8, 재질은 STD_GREY다', () => {
    expect(sample.analyzerVersion).toBe('0.2.8');
    expect(sample.material).toBe('STD_GREY');
  });

  it('PASS·WARN·FAIL이 모두 나온다', () => {
    const overall = new Set(
      Object.values(sample.cases).map((c) => c.expected.overall),
    );
    expect([...overall].sort()).toEqual(['FAIL', 'PASS', 'WARN']);
  });

  it.each(Object.entries(sample.cases))('%s', (name, { expected, result }) => {
    const evaluated = evaluate(name, result);
    expect(evaluated.complete).toBe(true);
    expect({
      overall: evaluated.verdict,
      MIN_WALL: rule(evaluated, 'MIN_WALL'),
      MIN_FEATURE: rule(evaluated, 'MIN_FEATURE'),
    }).toEqual(expected);
    // 다른 규칙(오버행·크기·메시 등)은 판정에 끼어들지 않는다
    const others = evaluated.checks.filter(
      (c) => !['MIN_WALL', 'MIN_FEATURE'].includes(c.ruleCode),
    );
    expect(others.every((c) => c.verdict === 'PASS')).toBe(true);
    expect(evaluated.autoQuoteAllowed).toBe(expected.overall !== 'FAIL');
  });
});
