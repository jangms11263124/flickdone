import { dfmAnalysis, dfmInput } from '../../test/support/dfm.fixture';
import {
  featureStatus,
  wallStatus,
} from '../../test/support/dfm-measurement-status.fixture';
import { samplePricingPolicy } from '../../test/support/pricing-policy.sample';
import type { DfmMeasurements } from './dfm.schema';
import { waivesAck } from './dfm-rules';
import { evaluateDfm } from './evaluate-dfm';
import { readWallExcludedObservation } from './wall-local-measurement';

function run(
  measurementStatus: unknown,
  wallLocalMinMm: DfmMeasurements['wallLocalMinMm'],
  patch: Partial<DfmMeasurements> = {},
  materialCode = 'STD_GREY',
) {
  return evaluateDfm(samplePricingPolicy, {
    ...dfmInput({
      ...dfmAnalysis(),
      ...patch,
      measurementStatus,
      wallLocalMinMm,
    }),
    materialCode,
  });
}
const minWall = (result: ReturnType<typeof run>) =>
  result.checks.find((c) => c.ruleCode === 'MIN_WALL');

/** 측정 상태 v2 국소 벽 두께 (108 BE 회신). P01 1.2mm, 기준 FAIL 0.4 · STD_GREY WARN 0.6 · HIGH_TEMP WARN 0.8 */
describe('MIN_WALL v2: min(P01, 인정 국소값)', () => {
  it.each([
    [0.3, 'FAIL', 0.3],
    ['0.39999', 'FAIL', 0.39999],
    [0.5, 'WARN', 0.5],
    [1, 'PASS', 1],
    [2, 'PASS', 1.2],
  ] as const)('국소 %s → %s (판정값 %s)', (local, verdict, measured) => {
    const result = run(wallStatus('PROBED'), local);
    expect(minWall(result)).toMatchObject({ verdict, measured });
    expect(result).toMatchObject({ complete: true, measurementIssues: [] });
    expect(result.reviewReasons).toEqual(
      verdict === 'FAIL' ? ['DFM_FAIL'] : [],
    );
  });

  it('재질을 바꾸면 재질 기준으로 다시 판정한다', () => {
    expect(minWall(run(wallStatus('PROBED'), 0.7))?.verdict).toBe('PASS');
    expect(
      minWall(run(wallStatus('PROBED'), 0.7, {}, 'HIGH_TEMP'))?.verdict,
    ).toBe('WARN');
  });

  it.each([
    ['NOT_RUN', 'MEASUREMENT_NOT_RUN', 'LOCAL_WALL_FACE_LIMIT'],
    ['FAILED', 'MEASUREMENT_FAILED', 'FLOAT32_GEOMETRY_COLLAPSE'],
  ] as const)(
    '국소 %s면 P01로 완료 판정을 대신하지 않는다',
    (state, code, reasonCode) => {
      const result = run(wallStatus(state), null);
      expect(minWall(result)).toBeUndefined();
      expect(result.geometry).not.toBeNull(); // 가격은 먼저 보인다
      expect(result).toMatchObject({
        complete: false,
        verdict: null,
        autoQuoteAllowed: false,
        canCalculate: false,
        reviewReasons: ['ANALYSIS_FAILED'],
        measurementIssues: [{ field: 'wallLocalMinMm', code, reasonCode }],
      });
      expect(result.incompleteMeasurements).toContain(
        `measurementStatus.wallLocalMinMm.${code}`,
      );
    },
  );

  it('미세 피처 NOT_RUN이 WARN이어도 국소 벽 NOT_RUN은 미완료로 남긴다 (S15P31D110-243)', () => {
    const result = run(
      {
        ...wallStatus('NOT_RUN'),
        minFeatureMm: featureStatus('NOT_RUN').minFeatureMm,
      },
      null,
      { minFeatureMm: null },
    );
    expect(result).toMatchObject({
      complete: false,
      verdict: null,
      reviewReasons: ['ANALYSIS_FAILED'],
      measurementIssues: [
        { field: 'wallLocalMinMm', code: 'MEASUREMENT_NOT_RUN' },
      ],
    });
    expect(
      result.checks.find((c) => c.ruleCode === 'MIN_FEATURE'),
    ).toMatchObject({ verdict: 'WARN', measured: null });
  });

  it('국소 미완료여도 P01에서 확인한 FAIL은 남긴다', () => {
    const result = run(wallStatus('NOT_RUN'), null, {
      wallThicknessP01Mm: 0.3,
    });
    expect(minWall(result)).toMatchObject({ verdict: 'FAIL', measured: 0.3 });
    expect(result).toMatchObject({
      verdict: 'FAIL',
      complete: false,
      reviewReasons: ['ANALYSIS_FAILED', 'DFM_FAIL'],
    });
  });

  it('정밀도 한계로 P01·국소 벽이 미측정이면 운영 검토로 보낸다 (4차 QA 6)', () => {
    const status = wallStatus('FAILED');
    if (status.schemaVersion !== 2) throw new Error('v2 fixture required');
    status.wallLocalMinMm.reasonCode = 'NUMERIC_RANGE_UNSUPPORTED';
    const result = run(status, null, { wallThicknessP01Mm: null });
    expect(result).toMatchObject({
      complete: false,
      autoQuoteAllowed: false,
      canCalculate: false,
      reviewReasons: ['ANALYSIS_FAILED'],
      measurementIssues: [
        {
          field: 'wallLocalMinMm',
          code: 'MEASUREMENT_FAILED',
          reasonCode: 'NUMERIC_RANGE_UNSUPPORTED',
        },
      ],
    });
    expect(result.incompleteMeasurements).toContain('wallThicknessP01Mm');
    expect(minWall(result)).toBeUndefined();
  });

  it('P01이 없으면 국소값만으로 완료하지 않고 FAIL만 남긴다', () => {
    const missing = { wallThicknessP01Mm: null };
    expect(minWall(run(wallStatus('PROBED'), 1, missing))).toBeUndefined();
    expect(minWall(run(wallStatus('PROBED'), 0.3, missing))?.verdict).toBe(
      'FAIL',
    );
  });
});

describe('제외 관측이 짧으면 검토 대신 동의 없는 안내', () => {
  it.each([
    [1, 0.3], // 제외 포함 FAIL
    [1, 0.5], // 제외 포함 WARN
  ] as const)(
    '국소 %s · 제외 %s → MIN_WALL 안내(WARN · 동의 없음), 자동 견적',
    (local, excluded) => {
      const result = run(wallStatus('PROBED', excluded), local);
      expect(minWall(result)).toMatchObject({
        verdict: 'WARN',
        measured: 1,
        threshold: 0.6,
        wallNotice: 'EXCLUDED_SHORT',
      });
      expect(minWall(result)?.explanation).toContain('둥글게');
      expect(waivesAck(minWall(result)!)).toBe(true); // 주문 동의 대상 아님
      expect(result).toMatchObject({
        complete: true,
        canCalculate: true,
        autoQuoteAllowed: true,
        reviewReasons: [],
      });
      expect(result.warnRuleCodes).toContain('MIN_WALL');
    },
  );

  it.each([
    [1, 0.9, 'PASS'], // 같은 PASS
    [0.5, 0.45, 'WARN'], // 같은 WARN
    [0.5, 0.3, 'WARN'], // 인정값이 이미 WARN이면 동의가 필요한 경고 그대로
    [0.3, 0.1, 'FAIL'], // 이미 FAIL
  ] as const)(
    '국소 %s · 제외 %s → 판정 %s 그대로, 안내를 붙이지 않는다',
    (local, excluded, verdict) => {
      const wall = minWall(run(wallStatus('PROBED', excluded), local));
      expect(wall?.verdict).toBe(verdict);
      expect(wall?.wallNotice).toBeUndefined();
      expect(waivesAck(wall!)).toBe(false);
    },
  );

  it('국소 미완료의 제외 관측은 저장만 하고 판정에 쓰지 않는다', () => {
    const result = run(wallStatus('NOT_RUN', 0.1), null);
    expect(result.reviewReasons).toEqual(['ANALYSIS_FAILED']);
    expect(minWall(result)).toBeUndefined();
  });

  it('P01이 국소값보다 작으면 min(P01, 국소값)으로 판정하고 안내는 붙이지 않는다', () => {
    const p01 = { wallThicknessP01Mm: 0.5 }; // WARN
    const wall = minWall(run(wallStatus('PROBED', 0.3), 1, p01));
    expect(wall).toMatchObject({ verdict: 'WARN', measured: 0.5 });
    expect(wall?.wallNotice).toBeUndefined();
  });

  it('재질 기준으로 다시 본다: 같은 제외 관측도 기준이 높은 재질에서는 인정값 WARN이 먼저다', () => {
    const std = minWall(run(wallStatus('PROBED', 0.5), 0.7));
    expect(std).toMatchObject({
      verdict: 'WARN',
      wallNotice: 'EXCLUDED_SHORT',
    });
    const highTemp = minWall(
      run(wallStatus('PROBED', 0.5), 0.7, {}, 'HIGH_TEMP'),
    );
    expect(highTemp?.verdict).toBe('WARN');
    expect(highTemp?.wallNotice).toBeUndefined();
  });
});

describe('국소 값과 상태가 맞지 않으면 미완료', () => {
  it.each([
    ['PROBED에 값 없음', wallStatus('PROBED'), null, 'INVALID_MEASURED_VALUE'],
    ['PROBED에 0', wallStatus('PROBED'), 0, 'INVALID_MEASURED_VALUE'],
    [
      'PROBED에 음수 문자열',
      wallStatus('PROBED'),
      '-1',
      'INVALID_MEASURED_VALUE',
    ],
    ['NOT_RUN에 잔여 값', wallStatus('NOT_RUN'), 0.5, 'STATE_VALUE_CONFLICT'],
    [
      'v1 상태에 국소 값',
      featureStatus('MEASURED'),
      0.5,
      'STATE_VALUE_CONFLICT',
    ],
    ['상태 없는 행에 국소 값', null, 0.5, 'STATE_VALUE_CONFLICT'],
  ] as const)('%s', (_, status, local, code) => {
    expect(run(status, local)).toMatchObject({
      complete: false,
      autoQuoteAllowed: false,
      measurementIssues: [{ field: 'wallLocalMinMm', code }],
    });
  });

  it.each([undefined, null])(
    'v1·상태 없는 기존 행(국소 값 %s)은 P01만으로 판정한다',
    (local) => {
      for (const status of [featureStatus('MEASURED'), null]) {
        const result = run(status, local, { wallThicknessP01Mm: 0.5 });
        expect(minWall(result)).toMatchObject({
          verdict: 'WARN',
          measured: 0.5,
        });
        expect(result.complete).toBe(true);
      }
    },
  );

  it('상태 JSON이 잘못되면 v2 미측정일 수 있어 P01 PASS로 판정하지 않고 FAIL만 남긴다', () => {
    expect(minWall(run({ schemaVersion: 2 }, null))).toBeUndefined();
    expect(
      minWall(run({ schemaVersion: 2 }, null, { wallThicknessP01Mm: 0.3 }))
        ?.verdict,
    ).toBe('FAIL');
  });
});

describe('v2 상태 JSON strict 형식', () => {
  const probed = () => {
    const status = wallStatus('PROBED', 0.2);
    if (status.schemaVersion !== 2) throw new Error('fixture');
    return status;
  };
  it.each([
    [
      'excludedObservation 키 없음',
      (s: ReturnType<typeof probed>) => {
        const wall = s.wallLocalMinMm as Partial<typeof s.wallLocalMinMm>; // NOSONAR: 필수 칸이라 단언을 지우면 delete가 tsc 오류(TS2790)
        delete wall.excludedObservation;
      },
    ],
    [
      '정의되지 않은 키',
      (s: ReturnType<typeof probed>) => {
        Object.assign(s.wallLocalMinMm, { normalDotRange: [-1, -0.5] });
      },
    ],
    [
      'hitFaceIds 빈 배열',
      (s: ReturnType<typeof probed>) => {
        if (s.wallLocalMinMm.state === 'PROBED')
          s.wallLocalMinMm.witness.hitFaceIds = [];
      },
    ],
    [
      '면 번호 실수',
      (s: ReturnType<typeof probed>) => {
        if (s.wallLocalMinMm.state === 'PROBED')
          s.wallLocalMinMm.witness.sourceFaceId = 1.5;
      },
    ],
    [
      '좌표 2개',
      (s: ReturnType<typeof probed>) => {
        if (s.wallLocalMinMm.state === 'PROBED')
          Object.assign(s.wallLocalMinMm.witness, { pointMm: [0, 0] });
      },
    ],
    [
      '제외 사유가 다름',
      (s: ReturnType<typeof probed>) => {
        const excluded = s.wallLocalMinMm.excludedObservation!; // NOSONAR: 선택 칸이라 단언을 지우면 Object.assign이 tsc 오류(TS2769)
        Object.assign(excluded, { reasonCode: 'OTHER' });
      },
    ],
    [
      '제외 최솟값 0',
      (s: ReturnType<typeof probed>) => {
        s.wallLocalMinMm.excludedObservation!.minimumMm = 0;
      },
    ],
    [
      '국소 상태 누락',
      (s: ReturnType<typeof probed>) => {
        delete (s as Partial<typeof s>).wallLocalMinMm; // NOSONAR: 필수 칸이라 단언을 지우면 delete가 tsc 오류(TS2790)
      },
    ],
  ])('%s → INVALID_STATUS_JSON', (_, mutate) => {
    const status = probed();
    mutate(status);
    expect(run(status, 1)).toMatchObject({
      complete: false,
      measurementIssues: [
        { field: 'minFeatureMm', code: 'INVALID_STATUS_JSON' },
      ],
    });
  });

  it('여러 도착 면 후보와 숫자가 든 사유 코드를 받는다', () => {
    const status = wallStatus('FAILED');
    const result = run(status, null);
    expect(result.measurementIssues).toEqual([
      {
        field: 'wallLocalMinMm',
        code: 'MEASUREMENT_FAILED',
        reasonCode: 'FLOAT32_GEOMETRY_COLLAPSE',
      },
    ]);
    const many = probed();
    if (many.wallLocalMinMm.state === 'PROBED')
      many.wallLocalMinMm.witness.hitFaceIds = [1, 2, 3];
    expect(run(many, 1).complete).toBe(true);
  });
});

/** 운영자 검토 화면용 제외 관측 (S15P31D110-427). 판정과 무관하게 저장된 근거만 읽는다 */
describe('readWallExcludedObservation', () => {
  it('PROBED·미측정 모두 제외 관측과 위치를 그대로 돌려준다', () => {
    for (const state of ['PROBED', 'NOT_RUN', 'FAILED'] as const)
      expect(readWallExcludedObservation(wallStatus(state, 0.072))).toEqual({
        minimumMm: 0.072,
        pointMm: [0, 0, 1],
        hitPointMm: [0, 0, 0.8],
      });
  });

  it.each([
    ['상태 없음', null],
    ['제외 관측 없음', wallStatus('PROBED')],
    ['v1 상태', featureStatus('MEASURED')],
    ['형식 오류', { schemaVersion: 2 }],
  ])('%s → null', (_, metadata) => {
    expect(readWallExcludedObservation(metadata)).toBeNull();
  });
});
