import { wallStatus } from '../../test/support/dfm-measurement-status.fixture';
import {
  meshErrorsText,
  readMeshErrors,
  reasonDetail,
  type ItemEvidence,
} from './review-evidence';

const MESH_ERRORS = {
  boundaryEdgeCount: 8,
  holeCount: 2,
  nonManifoldEdgeCount: 3,
  nonManifoldVertexCount: 1,
  selfIntersection: 'FOUND' as const,
  selfIntersectionPointMm: [1, 2, 3] as [number, number, number],
};

const item = (patch: Partial<ItemEvidence> = {}): ItemEvidence => ({
  checks: [],
  wallExcluded: null,
  meshErrors: null,
  hasAnalysis: true,
  repairStatus: 'NOT_NEEDED',
  measurementStatus: null,
  ...patch,
});

describe('readMeshErrors (S15P31D110-435)', () => {
  it('저장한 개수를 그대로, 워커가 더 보낸 교차 쌍은 응답에서 뺀다', () => {
    expect(
      readMeshErrors({ ...MESH_ERRORS, selfIntersectionPair: [4, 9] }),
    ).toEqual(MESH_ERRORS);
  });

  it.each([
    ['저장 전 분석', null],
    ['음수', { ...MESH_ERRORS, holeCount: -1 }],
    ['소수', { ...MESH_ERRORS, holeCount: 1.5 }],
    ['모르는 상태', { ...MESH_ERRORS, selfIntersection: 'MAYBE' }],
    ['키 빠짐', { holeCount: 1 }],
  ])('%s → null', (_, value) => {
    expect(readMeshErrors(value)).toBeNull();
  });
});

describe('reasonDetail (형상 사유 근거 한 줄)', () => {
  const wallCheck = {
    ruleCode: 'MIN_WALL',
    verdict: 'PASS',
    measured: 1.115,
    threshold: 0.6,
  };

  it('MIN_WALL_UNCERTAIN: 제외 관측과 기준, 판정에 쓴 측정값', () => {
    expect(
      reasonDetail(
        'MIN_WALL_UNCERTAIN',
        item({
          checks: [wallCheck],
          wallExcluded: {
            minimumMm: 0.072,
            pointMm: [0, 0, 1],
            hitPointMm: [0, 0, 0.9],
          },
        }),
      ),
    ).toBe(
      '제외 관측 0.072 mm가 기준 0.6 mm보다 짧아요(측정 1.115 mm). 마주 보지 않는 면까지의 거리라 판정에 넣지 않았어요',
    );
    // 근거가 없으면 지어내지 않는다
    expect(
      reasonDetail('MIN_WALL_UNCERTAIN', item({ checks: [wallCheck] })),
    ).toBeUndefined();
  });

  it('DFM_FAIL: 실패 규칙마다 측정 · 기준(단위별), 메시 오류는 개수', () => {
    expect(
      reasonDetail(
        'DFM_FAIL',
        item({
          meshErrors: MESH_ERRORS,
          checks: [
            { ...wallCheck, verdict: 'FAIL', measured: 0.4 },
            {
              ruleCode: 'OVERHANG',
              verdict: 'FAIL',
              measured: 0.452,
              threshold: 0.3,
            },
            {
              ruleCode: 'BUILD_VOLUME',
              verdict: 'FAIL',
              measured: null,
              threshold: null,
            },
            {
              ruleCode: 'MESH_ERROR',
              verdict: 'FAIL',
              measured: null,
              threshold: null,
            },
            { ...wallCheck, ruleCode: 'MIN_FEATURE', verdict: 'WARN' },
          ],
        }),
      ),
    ).toBe(
      'FAIL MIN_WALL(측정 0.4 mm · 기준 0.6 mm), OVERHANG(측정 45.2% · 기준 30%), BUILD_VOLUME, MESH_ERROR(열린 구멍 2개 · 잘못 이어진 모서리 3개 · 잘못 이어진 꼭짓점 1개 · 교차 면 있음)',
    );
    // 메시 오류 개수가 없는 옛 분석은 규칙 이름만
    expect(
      reasonDetail(
        'DFM_FAIL',
        item({
          checks: [
            {
              ruleCode: 'MESH_ERROR',
              verdict: 'FAIL',
              measured: null,
              threshold: null,
            },
          ],
        }),
      ),
    ).toBe('FAIL MESH_ERROR');
    expect(reasonDetail('DFM_FAIL', item())).toBeUndefined();
  });

  it('ANALYSIS_FAILED: 분석 결과 없음 → 수리 실패 → 측정하지 못한 항목 순서 (접수 당시 리비전 값만)', () => {
    expect(reasonDetail('ANALYSIS_FAILED', item({ hasAnalysis: false }))).toBe(
      '계산에 쓸 형상 분석 결과가 없었어요',
    );
    expect(
      reasonDetail('ANALYSIS_FAILED', item({ repairStatus: 'FAILED' })),
    ).toBe('메시를 자동으로 수리하지 못해 측정을 끝내지 못했어요');
    expect(
      reasonDetail(
        'ANALYSIS_FAILED',
        item({ measurementStatus: wallStatus('NOT_RUN') }),
      ),
    ).toBe('측정하지 못한 항목: 국소 벽 두께 NOT_RUN(LOCAL_WALL_FACE_LIMIT)');
    expect(reasonDetail('ANALYSIS_FAILED', item())).toBeUndefined();
  });

  it('COMPLEX_MODEL: 분석 결과 없음, 또는 시간 · 메모리 상한으로 빠진 측정만', () => {
    expect(reasonDetail('COMPLEX_MODEL', item({ hasAnalysis: false }))).toBe(
      '형상 분석이 시간 · 메모리 상한 안에 끝나지 않아 계산에 쓸 결과가 없었어요',
    );
    const wall = wallStatus('NOT_RUN', null, 'LOCAL_WALL_TIME_LIMIT');
    expect(
      reasonDetail(
        'COMPLEX_MODEL',
        item({
          measurementStatus: wall,
          hasSelfIntersection: null,
          hasEnclosedCavity: null,
          pinSplit: {
            state: 'ABANDONED',
            p01State: 'NOT_APPLIED',
            reasonCode: 'PIN_TIME_LIMIT',
          },
        }),
      ),
    ).toBe(
      '시간 · 메모리 상한으로 끝까지 재지 못한 항목: 국소 벽 두께 NOT_RUN(LOCAL_WALL_TIME_LIMIT), 자기 교차 확인 못 함, 내부 빈 공간 확인 못 함, 핀 분리 중단(PIN_TIME_LIMIT)',
    );
    // 상한이 아닌 미측정(면 수 상한)은 COMPLEX_MODEL 근거에 넣지 않는다
    expect(
      reasonDetail(
        'COMPLEX_MODEL',
        item({ measurementStatus: wallStatus('NOT_RUN') }),
      ),
    ).toBeUndefined();
  });

  it('형상 사유가 아니거나 품목이 없으면 비운다', () => {
    expect(reasonDetail('QUANTITY_LIMIT', item())).toBeUndefined();
    expect(reasonDetail('DFM_FAIL', undefined)).toBeUndefined();
  });

  it('개수가 모두 0이고 교차가 없으면 문제 없음이 아니라 개수로 잡히지 않는 문제라고 적는다 (!436 리뷰 P4)', () => {
    const zero = {
      ...MESH_ERRORS,
      boundaryEdgeCount: 0,
      holeCount: 0,
      nonManifoldEdgeCount: 0,
      nonManifoldVertexCount: 0,
    };
    for (const selfIntersection of ['NONE', 'NOT_CHECKED'] as const)
      expect(
        reasonDetail(
          'DFM_FAIL',
          item({
            meshErrors: { ...zero, selfIntersection },
            checks: [
              {
                ruleCode: 'MESH_ERROR',
                verdict: 'FAIL',
                measured: null,
                threshold: null,
              },
            ],
          }),
        ),
      ).toBe(
        'FAIL MESH_ERROR(개수로 잡히지 않는 형상 문제(면 방향 · 찌그러진 면 · 겹친 면 · 부피 등))',
      );
    // 교차만 있어도 개수 문구 그대로
    expect(meshErrorsText({ ...zero, selfIntersection: 'FOUND' })).toContain(
      '교차 면 있음',
    );
  });

  it('메시 오류 문구는 교차 면 상태를 셋으로 구분한다', () => {
    expect(
      meshErrorsText({ ...MESH_ERRORS, selfIntersection: 'NOT_CHECKED' }),
    ).toContain('교차 면 확인 못 함');
    expect(
      meshErrorsText({ ...MESH_ERRORS, selfIntersection: 'NONE' }),
    ).toContain('교차 면 없음');
  });
});

describe('reasonDetail 경계 (특성 시험)', () => {
  it('MIN_WALL_UNCERTAIN: 판정에 쓴 측정값이 없으면 괄호를 붙이지 않는다', () => {
    expect(
      reasonDetail(
        'MIN_WALL_UNCERTAIN',
        item({
          checks: [
            {
              ruleCode: 'MIN_WALL',
              verdict: 'PASS',
              measured: null,
              threshold: 0.6,
            },
          ],
          wallExcluded: {
            minimumMm: 0.072,
            pointMm: [0, 0, 1],
            hitPointMm: [0, 0, 0.9],
          },
        }),
      ),
    ).toBe(
      '제외 관측 0.072 mm가 기준 0.6 mm보다 짧아요. 마주 보지 않는 면까지의 거리라 판정에 넣지 않았어요',
    );
  });

  it('ANALYSIS_FAILED: 국소 벽 FAILED도 이유 코드와 함께 적는다', () => {
    expect(
      reasonDetail(
        'ANALYSIS_FAILED',
        item({
          measurementStatus: wallStatus('FAILED', null, 'LOCAL_WALL_ERROR'),
        }),
      ),
    ).toBe('측정하지 못한 항목: 국소 벽 두께 FAILED(LOCAL_WALL_ERROR)');
  });
});
