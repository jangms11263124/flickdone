import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { samplePricingPolicy } from '../../test/support/pricing-policy.sample';
import {
  evaluateMeshAnalysis,
  type DfmAnalysisRecord,
} from './mesh-analysis-adapter';
import {
  workerResultRow,
  type WorkerMeasurement,
} from './worker-result-row.fixture-spec';

// 핀·단독 막대·얇은 판의 PASS/WARN/FAIL 경계(재질 STD_GREY: 벽 0.4 FAIL·0.6 WARN, 미세 피처 0.3 WARN).
// 실제 통합 분석기(0.2.7)가 AI/mesh_measurement/tests/fixtures/pin_boundary를 분석한 결과를
// DB 행과 같은 모양으로 옮겨 BE 판정까지 이어 본다(tools/pin_boundary_cases.py analyze).
// 몸체에 붙은 가는 막대는 돌출부라 미세 피처 WARN, 몸체 없는 막대는 부품 자체라 벽으로 판정한다.
type Verdict = 'PASS' | 'WARN' | 'FAIL';
/** UTF-16 코드 단위 순서(인수 없는 sort()와 같은 순서) */
const byCodeUnit = (a: string, b: string) => (a < b ? -1 : Number(a > b));
type WorkerResult = WorkerMeasurement & {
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

const toRow = (name: string, result: WorkerResult): DfmAnalysisRecord => ({
  ...workerResultRow(result, {
    id: `analysis-${name}`,
    analysisKey: `key-${name}`,
    settingsHash: 'hash-pin-boundary',
    outputStorageKey: null,
  }),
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

describe('핀·단독 막대·얇은 판 경계 → BE DFM 판정 (분석기 0.2.7)', () => {
  it('분석 결과는 0.2.7, 재질은 STD_GREY다', () => {
    expect(sample.analyzerVersion).toBe('0.2.7');
    expect(sample.material).toBe('STD_GREY');
  });

  it('PASS·WARN·FAIL이 모두 나온다', () => {
    const overall = new Set(
      Object.values(sample.cases).map((c) => c.expected.overall),
    );
    expect([...overall].sort(byCodeUnit)).toEqual(['FAIL', 'PASS', 'WARN']);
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
