import { dfmAnalysis, dfmInput } from '../../test/support/dfm.fixture';
import { featureStatus } from '../../test/support/dfm-measurement-status.fixture';
import { samplePricingPolicy } from '../../test/support/pricing-policy.sample';
import { evaluateDfm } from './evaluate-dfm';
import type { DfmMeasurements } from './dfm.schema';

// 요구사항 v1.1 6.3의 독립 규칙을 조합한다. 기대값은 판정 함수에서 만들지 않는다.
const combinations = [
  ['0.3999999999999999999', 'FAIL'],
  ['0.4', 'WARN'],
  ['0.6', 'PASS'],
] as const;
const featureCombinations = [
  ['0.2999999999999999999', 'WARN'],
  ['0.3', 'PASS'],
] as const;
const FLAGS = [false, true] as const;
// 오버행 · 공동 · 수리 여부의 모든 조합 (오버행이 가장 바깥)
const flagCombinations = FLAGS.flatMap((overhang) =>
  FLAGS.flatMap((cavity) =>
    FLAGS.map((repaired) => ({ overhang, cavity, repaired })),
  ),
);
const cases = combinations.flatMap(([wall, wallVerdict]) =>
  featureCombinations.flatMap(([feature, featureVerdict]) =>
    flagCombinations.map(({ overhang, cavity, repaired }) => ({
      name: `벽=${wallVerdict}, 피처=${featureVerdict}, 오버행=${overhang}, 공동=${cavity}, 수리=${repaired}`,
      wall,
      wallVerdict,
      feature,
      featureVerdict,
      overhang,
      cavity,
      repaired,
    })),
  ),
);
/** UTF-16 코드 단위 순서(인수 없는 sort()와 같은 순서) */
const byCodeUnit = (a: string, b: string) => (a < b ? -1 : Number(a > b));

describe('F2-03 독립 DFM 규칙의 중첩', () => {
  it.each(cases)('$name', (c) => {
    const a = dfmAnalysis(undefined, c.overhang ? 0.30000000000000004 : 0.3);
    Object.assign(a, {
      wallThicknessP01Mm: c.wall,
      minFeatureMm: c.feature,
      hasEnclosedCavity: c.cavity,
      ...(c.repaired
        ? {
            repairStatus: 'SUCCEEDED',
            measuredTarget: 'REPAIRED',
            outputStorageKey: 'fixture/repaired.stl',
            isWatertight: false,
            isManifold: false,
            hasSelfIntersection: true,
          }
        : {}),
    });
    const input = dfmInput(a);
    const before = JSON.stringify(input);
    const result = evaluateDfm(samplePricingPolicy, input);
    const expected = {
      MIN_WALL: c.wallVerdict,
      MIN_FEATURE: c.featureVerdict,
      OVERHANG: c.overhang ? 'WARN' : 'PASS',
      ENCLOSED_CAVITY: c.cavity ? 'WARN' : 'PASS',
      MESH_ERROR: c.repaired ? 'WARN' : 'PASS',
      BUILD_VOLUME: 'PASS',
    };
    expect(
      Object.fromEntries(result.checks.map((r) => [r.ruleCode, r.verdict])),
    ).toEqual(expected);
    const fail = c.wallVerdict === 'FAIL';
    const warn = Object.values(expected).includes('WARN');
    let verdict = warn ? 'WARN' : 'PASS';
    if (fail) verdict = 'FAIL';
    expect(result).toMatchObject({
      complete: true,
      canCalculate: true,
      autoQuoteAllowed: !fail,
      verdict,
      reviewReasons: fail ? ['DFM_FAIL'] : [],
    });
    expect(result.warnRuleCodes.toSorted(byCodeUnit)).toEqual(
      Object.entries(expected)
        .filter(([, verdict]) => verdict === 'WARN')
        .map(([code]) => code)
        .sort(byCodeUnit),
    );
    expect(JSON.stringify(input)).toBe(before);
  });

  const nullableFields = [
    'bboxMm',
    'orientations',
    'volumeMm3',
    'surfaceAreaMm2',
    'overhangRatio',
    'wallThicknessP01Mm',
    'minFeatureMm',
    'hasEnclosedCavity',
    'isWatertight',
    'isManifold',
    'hasSelfIntersection',
  ] as const;
  it.each(nullableFields)(
    '수리 실패와 %s 누락이 중첩돼도 알려진 FAIL을 보존한다',
    (field) => {
      const result = evaluateDfm(
        samplePricingPolicy,
        dfmInput({
          ...dfmAnalysis(),
          repairStatus: 'FAILED',
          [field]: null,
        }),
      );
      expect(result).toMatchObject({
        complete: false,
        canCalculate: false,
        autoQuoteAllowed: false,
        verdict: 'FAIL',
        geometry: null,
        reviewReasons: ['ANALYSIS_FAILED', 'DFM_FAIL'],
      });
      expect(result.checks).toContainEqual(
        expect.objectContaining({ ruleCode: 'MESH_ERROR', verdict: 'FAIL' }),
      );
    },
  );

  const uncertain = [
    featureStatus('FAILED'),
    featureStatus('NONE_DETECTED'),
    {},
  ].flatMap((status) =>
    (
      [
        { wallThicknessP01Mm: '0.3999999999999999999' },
        { repairStatus: 'FAILED' },
        { hasEnclosedCavity: true },
      ] satisfies Partial<DfmMeasurements>[]
    ).map((patch) => ({ status, patch })),
  );
  it.each(uncertain)(
    '불확실한 피처와 다른 판정 %j를 독립적으로 보존한다',
    ({ status, patch }) => {
      const result = evaluateDfm(
        samplePricingPolicy,
        dfmInput({
          ...dfmAnalysis(),
          ...patch,
          minFeatureMm: null,
          measurementStatus: status,
        }),
      );
      expect(result.complete).toBe(false);
      expect(result.autoQuoteAllowed).toBe(false);
      expect(result.reviewReasons).toContain('ANALYSIS_FAILED');
      expect(
        result.checks.find((c) => c.ruleCode === 'MIN_FEATURE'),
      ).toBeUndefined();
      if ('hasEnclosedCavity' in patch) {
        expect(result.verdict).toBeNull();
        expect(result.checks).toContainEqual(
          expect.objectContaining({
            ruleCode: 'ENCLOSED_CAVITY',
            verdict: 'WARN',
          }),
        );
      } else {
        expect(result.verdict).toBe('FAIL');
        expect(result.reviewReasons).toContain('DFM_FAIL');
      }
    },
  );

  // 미세 피처 NOT_RUN은 WARN 한 줄로 끝나고 다른 판정·미완료는 그대로 (S15P31D110-243)
  it.each([
    [
      { wallThicknessP01Mm: '0.3999999999999999999' },
      { complete: true, verdict: 'FAIL', reviewReasons: ['DFM_FAIL'] },
    ],
    [
      { repairStatus: 'FAILED' },
      {
        complete: false,
        verdict: 'FAIL',
        reviewReasons: ['ANALYSIS_FAILED', 'DFM_FAIL'],
      },
    ],
    [
      { hasEnclosedCavity: true },
      { complete: true, verdict: 'WARN', reviewReasons: [] },
    ],
    [
      { volumeMm3: null },
      { complete: false, verdict: null, reviewReasons: ['ANALYSIS_FAILED'] },
    ],
  ] satisfies [Partial<DfmMeasurements>, object][])(
    'NOT_RUN과 다른 판정 %j를 함께 보존한다',
    (patch, expected) => {
      const result = evaluateDfm(
        samplePricingPolicy,
        dfmInput({
          ...dfmAnalysis(),
          ...patch,
          minFeatureMm: null,
          measurementStatus: featureStatus('NOT_RUN'),
        }),
      );
      expect(result).toMatchObject({
        ...expected,
        canCalculate: expected.complete,
        autoQuoteAllowed: expected.complete && expected.verdict !== 'FAIL',
        measurementIssues: [],
      });
      expect(
        result.checks.find((c) => c.ruleCode === 'MIN_FEATURE'),
      ).toMatchObject({ verdict: 'WARN', measured: null });
    },
  );
});
