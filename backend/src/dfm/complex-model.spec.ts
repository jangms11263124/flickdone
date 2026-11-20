import { dfmAnalysis, dfmInput } from '../../test/support/dfm.fixture';
import { wallStatus } from '../../test/support/dfm-measurement-status.fixture';
import { samplePricingPolicy } from '../../test/support/pricing-policy.sample';
import { isComplexFailure, isResourceLimit } from './complex-model';
import type { DfmMeasurements } from './dfm.schema';
import { evaluateDfm } from './evaluate-dfm';
import { pinSplitLimit } from './pin-split';

const run = (patch: Partial<DfmMeasurements>) =>
  evaluateDfm(samplePricingPolicy, dfmInput({ ...dfmAnalysis(), ...patch }));

/** 국소 벽을 상한 사유로 못 잰 측정 상태 */
function wallLimited(reasonCode: string) {
  return wallStatus('NOT_RUN', null, reasonCode);
}

describe('COMPLEX_MODEL 측정을 끝까지 못 한 복잡한 모델 (docs/ai/complex-model-review.md)', () => {
  it.each([
    'LOCAL_WALL_TIME_LIMIT',
    'LOCAL_WALL_MEMORY_ESTIMATE_LIMIT',
    'ANALYSIS_DEADLINE_EXCEEDED',
  ])(
    '국소 벽 %s 미측정은 실패 대신 운영자 검토로 보내고 가격 형상은 넘긴다',
    (reasonCode) => {
      const result = run({
        wallLocalMinMm: null,
        measurementStatus: wallLimited(reasonCode),
      });
      expect(result).toMatchObject({
        verdict: null,
        complete: false,
        autoQuoteAllowed: false,
        reviewReasons: ['COMPLEX_MODEL'],
      });
      expect(result.geometry).toMatchObject({ volumeMm3: '1000' });
    },
  );

  it('실제 2.1M 면 모델(H007 세분)처럼 국소 벽 FAILED · 미세 피처 시간 상한 · 빈 공간 미확인이 함께여도 COMPLEX_MODEL 하나다', () => {
    const status = wallStatus('FAILED', null, 'LOCAL_WALL_TIME_LIMIT');
    const result = evaluateDfm(
      samplePricingPolicy,
      dfmInput({
        ...dfmAnalysis(),
        wallLocalMinMm: null,
        minFeatureMm: null,
        hasEnclosedCavity: null,
        measurementStatus: {
          ...status,
          minFeatureMm: {
            state: 'NOT_RUN',
            method: 'fixture',
            reasonCode: 'FEATURE_TIMEOUT',
            evidence: null,
          },
        },
      }),
    );
    expect(result).toMatchObject({
      verdict: null,
      complete: false,
      autoQuoteAllowed: false,
      reviewReasons: ['COMPLEX_MODEL'],
    });
    expect(result.geometry).toMatchObject({ volumeMm3: '1000' });
  });

  it('상한이 아닌 미측정(면 수 · 계산 정밀도)은 지금처럼 ANALYSIS_FAILED다', () => {
    expect(
      run({ wallLocalMinMm: null, measurementStatus: wallStatus('NOT_RUN') })
        .reviewReasons,
    ).toEqual(['ANALYSIS_FAILED']);
    expect(
      run({ wallLocalMinMm: null, measurementStatus: wallStatus('FAILED') })
        .reviewReasons,
    ).toEqual(['ANALYSIS_FAILED']);
  });

  it('열린 · 교차 메시라 빈 공간을 못 잰 것은 복잡한 모델이 아니다', () => {
    for (const patch of [
      { isWatertight: false },
      { isManifold: false },
      { hasSelfIntersection: true },
    ])
      expect(
        run({ ...patch, hasEnclosedCavity: null }).reviewReasons,
      ).not.toContain('COMPLEX_MODEL');
    // 수리하지 못한 메시는 MESH_ERROR FAIL로 판정한다
    expect(
      run({ repairStatus: 'FAILED', hasEnclosedCavity: null }).reviewReasons,
    ).toEqual(['ANALYSIS_FAILED', 'DFM_FAIL']);
  });

  it.each([
    [{ state: 'ABANDONED', reasonCode: 'PIN_TIME_LIMIT' }, true],
    [{ state: 'ABANDONED', reasonCode: 'PIN_CANDIDATE_LIMIT' }, true],
    [
      {
        state: 'APPLIED',
        p01State: 'ABANDONED',
        p01Reason: 'PIN_CANDIDATE_LIMIT',
      },
      true,
    ],
    [{ state: 'ABANDONED', reasonCode: 'PIN_WITNESS_MISMATCH' }, false],
    [{ state: 'ABANDONED', reasonCode: 'NO_WALL_LEFT' }, false],
    // 사유를 저장하기 전 요약
    [{ state: 'ABANDONED' }, false],
  ])(
    '핀 분리 포기 %j는 판정을 그대로 두고 검토만 더한다(%s)',
    (split, limited) => {
      const pinSplit = {
        p01State: 'NOT_APPLIED',
        minimumPinWidthMm: null,
        ...split,
      };
      const result = run({ pinSplit });
      expect(result.verdict).toBe(run({}).verdict);
      expect(result.complete).toBe(true);
      expect(result.autoQuoteAllowed).toBe(!limited);
      expect(result.reviewReasons).toEqual(limited ? ['COMPLEX_MODEL'] : []);
    },
  );

  it('상한 미측정과 FAIL 판정이 함께면 둘 다 운영자에게 보인다', () => {
    const result = run({
      wallThicknessP01Mm: 0.2,
      wallLocalMinMm: null,
      measurementStatus: wallLimited('LOCAL_WALL_TIME_LIMIT'),
    });
    expect(result.reviewReasons).toEqual(['COMPLEX_MODEL', 'DFM_FAIL']);
  });

  it('상한 사유 접미사는 워커 RESOURCE_LIMIT_SUFFIXES와 같다', () => {
    for (const code of [
      'INTERSECTION_TIME_LIMIT',
      'FEATURE_TIMEOUT',
      'ANALYZER_MEMORY_LIMIT',
      'LOCAL_WALL_MEMORY_ESTIMATE_LIMIT',
      'ANALYSIS_DEADLINE_EXCEEDED',
    ])
      expect(isResourceLimit(code)).toBe(true);
    for (const code of ['PIN_CANDIDATE_LIMIT', 'LOCAL_WALL_FACE_LIMIT', null])
      expect(isResourceLimit(code)).toBe(false);
  });

  it('분석 작업은 끝난(FAILED) 작업의 복잡한 모델 코드만 본다', () => {
    expect(
      isComplexFailure({ status: 'FAILED', lastError: 'MODEL_TOO_COMPLEX' }),
    ).toBe(true);
    expect(
      isComplexFailure({
        status: 'FAILED',
        lastError: 'ANALYZER_MEMORY_LIMIT',
      }),
    ).toBe(true);
    // 동시 실행 메모리 초과 뒤 단독 재시도를 기다리는 작업
    expect(
      isComplexFailure({
        status: 'QUEUED',
        lastError: 'ANALYZER_MEMORY_LIMIT',
      }),
    ).toBe(false);
    expect(
      isComplexFailure({
        status: 'FAILED',
        lastError: 'ANALYSIS_TIME_EXHAUSTED',
      }),
    ).toBe(false);
    expect(isComplexFailure(null)).toBe(false);
  });

  it('핀 분리 요약 모양이 다르면 상한으로 보지 않는다', () => {
    expect(pinSplitLimit(null)).toBeNull();
    expect(pinSplitLimit({ state: 1 })).toBeNull();
  });
});
