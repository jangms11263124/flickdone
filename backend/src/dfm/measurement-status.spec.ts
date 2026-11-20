import { dfmAnalysis, dfmInput } from '../../test/support/dfm.fixture';
import {
  featureProfile,
  featureStatus,
  verifiedFeatureOptions,
} from '../../test/support/dfm-measurement-status.fixture';
import { samplePricingPolicy } from '../../test/support/pricing-policy.sample';
import type { DfmMeasurements } from './dfm.schema';
import { evaluateDfm } from './evaluate-dfm';
import type { DfmEvaluationOptions } from './measurement-status.schema';

function run(
  measurementStatus: unknown,
  minFeatureMm: DfmMeasurements['minFeatureMm'] = null,
  options?: DfmEvaluationOptions,
  patch?: Partial<DfmMeasurements>,
) {
  return evaluateDfm(
    samplePricingPolicy,
    dfmInput({ ...dfmAnalysis(), ...patch, measurementStatus, minFeatureMm }),
    options,
  );
}

describe('DFM-01~05 측정 상태 소비·모순 검증', () => {
  it.each([
    [0.29999, 'WARN'],
    [0.3, 'PASS'],
    [0.30001, 'PASS'],
    ['0.00000000000000000001', 'WARN'],
  ] as const)('신규 측정 %s는 기존 임계값으로 %s', (value, verdict) => {
    const result = run(featureStatus('MEASURED'), value);
    expect(result.complete).toBe(true);
    expect(
      result.checks.find((c) => c.ruleCode === 'MIN_FEATURE'),
    ).toMatchObject({
      verdict,
      threshold: 0.3,
    });
  });

  it.each([null, 0, -1, Number.NaN, Infinity, -Infinity, '', 'NaN', '0', '-1'])(
    '신규 MEASURED의 비정상 수치 %s는 예외 대신 보류한다',
    (value) => {
      const result = run(featureStatus('MEASURED'), value);
      // 측정값만 보류하고 가격 형상은 넘긴다(운영자 확인)
      expect(result).toMatchObject({
        complete: false,
        canCalculate: false,
        autoQuoteAllowed: false,
        measurementIssues: [{ code: 'INVALID_MEASURED_VALUE' }],
      });
      expect(result.geometry).not.toBeNull();
    },
  );

  it('승인된 부재만 측정값 null을 유지하며 해당 규칙 PASS로 판정한다', () => {
    const input = dfmInput({
      ...dfmAnalysis(),
      minFeatureMm: null,
      measurementStatus: featureStatus('NONE_DETECTED'),
    });
    const before = JSON.stringify(input);
    const result = evaluateDfm(
      samplePricingPolicy,
      input,
      verifiedFeatureOptions,
    );
    expect(result).toMatchObject({ complete: true, verdict: 'PASS' });
    expect(
      result.checks.find((c) => c.ruleCode === 'MIN_FEATURE'),
    ).toMatchObject({
      verdict: 'PASS',
      measured: null,
      rawMeasured: null,
      threshold: 0.3,
      unit: 'MM',
    });
    expect(result.checks).toHaveLength(6);
    expect(JSON.stringify(input)).toBe(before);
  });

  it.each([
    undefined,
    { verifiedFeatureProfiles: [] },
    { verifiedFeatureProfiles: [{ ...featureProfile, profileId: 'unknown' }] },
    { verifiedFeatureProfiles: [{ ...featureProfile, method: 'unknown' }] },
    {
      verifiedFeatureProfiles: [
        { ...featureProfile, analyzerVersion: 'other' },
      ],
    },
    { verifiedFeatureProfiles: [{ ...featureProfile, settingsHash: 'other' }] },
    { verifiedFeatureProfiles: [{ ...featureProfile, validationRef: '' }] },
  ])(
    '실제 검토 프로파일과 일치하지 않으면 부재를 승인하지 않는다: %j',
    (options) => {
      expect(run(featureStatus('NONE_DETECTED'), null, options)).toMatchObject({
        complete: false,
        autoQuoteAllowed: false,
        measurementIssues: [{ code: 'UNAPPROVED_ABSENCE_PROFILE' }],
      });
    },
  );

  it.each([
    { inspectionCompleted: false },
    { scopeSupported: false },
    { detectedCount: 1 },
  ])('불완전한 부재 근거 %j를 거절한다', (patch) => {
    const status = featureStatus('NONE_DETECTED');
    if (status.minFeatureMm.state !== 'NONE_DETECTED')
      throw new Error('fixture');
    Object.assign(status.minFeatureMm.evidence, patch);
    expect(run(status, null, verifiedFeatureOptions)).toMatchObject({
      complete: false,
      measurementIssues: [{ code: 'ABSENCE_EVIDENCE_INCOMPLETE' }],
    });
  });

  it.each(['NONE_DETECTED', 'FAILED', 'NOT_RUN'] as const)(
    '%s에 남아 있는 수치는 재사용하지 않는다',
    (state) => {
      expect(
        run(featureStatus(state), 1, verifiedFeatureOptions),
      ).toMatchObject({
        complete: false,
        autoQuoteAllowed: false,
        measurementIssues: [{ code: 'STATE_VALUE_CONFLICT' }],
      });
    },
  );

  it.each(['NONE_DETECTED', 'FAILED', 'NOT_RUN'] as const)(
    '%s의 잔여 0도 부재나 측정 성공으로 바꾸지 않는다',
    (state) => {
      expect(
        run(featureStatus(state), 0, verifiedFeatureOptions),
      ).toMatchObject({
        complete: false,
        measurementIssues: [{ code: 'STATE_VALUE_CONFLICT' }],
      });
    },
  );

  it('분석 출처가 없으면 승인 프로파일이 있어도 부재를 인정하지 않는다', () => {
    const input = dfmInput({
      ...dfmAnalysis(),
      minFeatureMm: null,
      measurementStatus: featureStatus('NONE_DETECTED'),
    });
    input.source = null;
    expect(
      evaluateDfm(samplePricingPolicy, input, verifiedFeatureOptions),
    ).toMatchObject({
      complete: false,
      autoQuoteAllowed: false,
      measurementIssues: [{ code: 'UNAPPROVED_ABSENCE_PROFILE' }],
    });
  });

  it.each(['ERROR\n', 'ERROR\r', 'ERROR\u2028', 'ERROR\u2029'])(
    '사유 코드의 줄바꿈 %j를 허용하지 않는다',
    (reasonCode) => {
      const metadata = featureStatus('FAILED');
      metadata.minFeatureMm.reasonCode = reasonCode;
      expect(run(metadata)).toMatchObject({
        measurementIssues: [{ code: 'INVALID_STATUS_JSON' }],
      });
    },
  );

  it('FAILED의 실패 근거를 보존한다', () => {
    expect(run(featureStatus('FAILED'))).toMatchObject({
      complete: false,
      reviewReasons: ['ANALYSIS_FAILED'],
      measurementIssues: [
        {
          field: 'minFeatureMm',
          code: 'MEASUREMENT_FAILED',
          reasonCode: 'ALGORITHM_ERROR',
        },
      ],
    });
  });

  it.each([
    'NOT_IMPLEMENTED',
    'FEATURE_TRIANGLE_LIMIT_EXCEEDED',
    'FEATURE_TIMEOUT',
    'PARTIAL_FEATURE_SCOPE',
    'NO_SUPPORTED_FEATURE_OBSERVATION',
  ])(
    'NOT_RUN(%s)은 측정값 없는 MIN_FEATURE WARN으로 판정을 마친다 (S15P31D110-243)',
    (reasonCode) => {
      const metadata = featureStatus('NOT_RUN');
      metadata.minFeatureMm.reasonCode = reasonCode;
      const result = run(metadata);
      // 시간 상한(FEATURE_TIMEOUT)은 판정은 그대로 두고 복잡한 모델로 운영자 검토를 더한다
      const limited = reasonCode === 'FEATURE_TIMEOUT';
      expect(result).toMatchObject({
        complete: true,
        canCalculate: true,
        autoQuoteAllowed: !limited,
        verdict: 'WARN',
        warnRuleCodes: ['MIN_FEATURE'],
        reviewReasons: limited ? ['COMPLEX_MODEL'] : [],
        incompleteMeasurements: [],
        measurementIssues: [],
      });
      expect(result.checks).toHaveLength(6);
      expect(
        result.checks.find((c) => c.ruleCode === 'MIN_FEATURE'),
      ).toMatchObject({
        verdict: 'WARN',
        measured: null,
        rawMeasured: null,
        threshold: 0.3,
        unit: 'MM',
      });
    },
  );

  it.each([
    {},
    [],
    false,
    0,
    'NONE_DETECTED',
    { schemaVersion: 2, minFeatureMm: featureStatus('MEASURED').minFeatureMm },
    { schemaVersion: 1, minFeatureMm: { state: 'UNKNOWN' } },
    { ...featureStatus('MEASURED'), otherMeasurement: {} },
    {
      schemaVersion: 1,
      minFeatureMm: {
        ...featureStatus('MEASURED').minFeatureMm,
        reasonCode: 'ERROR',
      },
    },
    {
      schemaVersion: 1,
      minFeatureMm: { ...featureStatus('FAILED').minFeatureMm, reasonCode: '' },
    },
    {
      schemaVersion: 1,
      minFeatureMm: {
        ...featureStatus('FAILED').minFeatureMm,
        reasonCode: 'raw error',
      },
    },
    {
      schemaVersion: 1,
      minFeatureMm: {
        ...featureStatus('FAILED').minFeatureMm,
        reasonCode: 'A'.repeat(65),
      },
    },
    {
      schemaVersion: 1,
      minFeatureMm: {
        ...featureStatus('NONE_DETECTED').minFeatureMm,
        evidence: null,
      },
    },
    {
      ...featureStatus('NONE_DETECTED'),
      verifiedFeatureProfiles: [featureProfile],
    },
  ])('잘못된 상태 JSON %j는 기존 수치 호환으로 우회하지 않는다', (metadata) => {
    expect(run(metadata, 1, verifiedFeatureOptions)).toMatchObject({
      complete: false,
      autoQuoteAllowed: false,
      measurementIssues: [{ code: 'INVALID_STATUS_JSON' }],
    });
  });

  it.each([undefined, null])(
    '상태 없는 기존 행 %s의 수치 판정을 유지한다',
    (metadata) => {
      expect(run(metadata, 0).verdict).toBe('WARN');
      expect(run(metadata, 1).verdict).toBe('PASS');
      expect(run(metadata, null)).toMatchObject({
        complete: false,
        verdict: null,
      });
    },
  );

  it.each([
    { wallThicknessP01Mm: 0.39999 },
    { volumeMm3: null },
    { hasEnclosedCavity: null },
    { repairStatus: 'FAILED' as const },
  ])('검증된 부재도 다른 FAIL·미완료 %j를 덮어쓰지 않는다', (patch) => {
    const result = run(
      featureStatus('NONE_DETECTED'),
      null,
      verifiedFeatureOptions,
      patch,
    );
    expect(result.autoQuoteAllowed).toBe(false);
    expect(
      result.checks.find((c) => c.ruleCode === 'MIN_FEATURE')?.verdict,
    ).toBe('PASS');
  });

  it('잘못된 상태를 보류하면서도 이미 확인한 벽 두께 FAIL을 유지한다', () => {
    expect(
      run({}, 1, undefined, { wallThicknessP01Mm: 0.39999 }),
    ).toMatchObject({
      verdict: 'FAIL',
      complete: false,
      reviewReasons: ['ANALYSIS_FAILED', 'DFM_FAIL'],
    });
  });
});
