import type { ModelInterpretation } from '../api/contract';
import type { ModelJob, ModelJobResult } from '../api/model-jobs-api';

/**
 * 테스트용 작업: "앉아 있는 아기 고양이 키링" 새로 만들기, 가장 긴 변 40mm, 고리 구멍 4mm (docs/api.md 14장 응답 형식).
 * 예전 키링 고리(KEYRING_LOOP) 작업이다. 지금 해석이 보내는 키링 구멍은 keyringHoleJob
 */
export function modelJob(overrides: Partial<ModelJob> = {}): ModelJob {
  return {
    jobId: 'mjb_1',
    kind: 'GENERATE',
    status: 'WAITING_GPU',
    stage: null,
    plan: {
      generative: {
        mode: 'GENERATE',
        promptEn: 'A cute baby cat figurine sitting with a keyring loop.',
        subject: 'baby cat figurine',
      },
      operations: [
        { op: 'KEYRING_LOOP', holeDiameterMm: 4, bandThicknessMm: 2 },
      ],
    },
    output: { maxDimensionMm: 40, minWallMm: 0.6 },
    sourceFileId: null,
    sourceJobId: null,
    result: null,
    failure: null,
    resultFileId: null,
    queueAhead: null,
    createdAt: '2026-11-03T05:14:00.000Z',
    startedAt: null,
    updatedAt: '2026-11-03T05:14:00.000Z',
    finishedAt: null,
    ...overrides,
  };
}

/** 테스트용 결과 (계약 7.1 예시: 받침 36% WARN, 미세 피처 확인하지 못함, 얇은 곳 두껍게) */
export function jobResult(
  overrides: Partial<ModelJobResult> = {},
): ModelJobResult {
  return {
    files: [
      {
        name: 'result.stl',
        role: 'PRINT',
        contentType: 'model/stl',
        sizeBytes: 8_123_456,
      },
      {
        name: 'preview.glb',
        role: 'PREVIEW',
        contentType: 'model/gltf-binary',
        sizeBytes: 4_133_280,
      },
    ],
    mesh: {
      bboxMm: { x: 26.1, y: 22.4, z: 40 },
      volumeMm3: 9120.5,
      triangleCount: 300_000,
      isWatertight: true,
      components: 1,
    },
    dfmPreview: {
      verdict: 'WARN',
      unmeasured: ['MIN_FEATURE'],
      checks: [
        { ruleCode: 'BUILD_VOLUME', verdict: 'PASS', autoFixed: false },
        {
          ruleCode: 'MIN_WALL',
          verdict: 'PASS',
          measured: 0.62,
          threshold: 0.6,
          autoFixed: true,
        },
        {
          ruleCode: 'MIN_FEATURE',
          verdict: 'UNMEASURED',
          threshold: 0.3,
          autoFixed: false,
        },
        {
          ruleCode: 'OVERHANG',
          verdict: 'WARN',
          measured: 0.36,
          threshold: 0.3,
          autoFixed: false,
        },
      ],
    },
    warnings: [
      {
        code: 'THICKENED',
        message: '0.6mm보다 얇은 부분을 출력할 수 있게 두껍게 만들었어요.',
      },
    ],
    ...overrides,
  };
}

/** 테스트용 다 만든 작업: 접수 05:14, 시작 05:15, 끝 05:17:08 (만드는 데 2분 8초) */
export function succeededJob(
  overrides: Partial<Omit<ModelJob, 'result'>> = {},
  result: ModelJobResult = jobResult(),
) {
  const job = modelJob({
    status: 'SUCCEEDED',
    stage: null,
    startedAt: '2026-11-03T05:15:00.000Z',
    updatedAt: '2026-11-03T05:17:08.000Z',
    finishedAt: '2026-11-03T05:17:08.000Z',
    ...overrides,
  });
  return { ...job, result };
}

/** 테스트용 해석 (계약 3장 응답 예시와 같은 모양). 예전 키링 고리(KEYRING_LOOP) 해석이다. 키링 구멍은 keyringHoleInterpretation */
export function interpretation(
  overrides: Partial<ModelInterpretation> = {},
): ModelInterpretation {
  return {
    interpretationId: 'int_1',
    kind: 'GENERATE',
    summaryKo:
      '앉아 있는 아기 고양이 피규어를 새로 만들고, 가장 긴 변을 40mm로 맞춘 뒤 머리 위에 키링 고리를 달아요.',
    plan: {
      generative: {
        mode: 'GENERATE',
        promptEn: 'A cute baby cat figurine sitting with a keyring loop.',
        subject: 'baby cat figurine',
      },
      operations: [
        { op: 'RESIZE', axis: 'LONGEST', targetMm: 40, keepProportions: true },
        { op: 'KEYRING_LOOP', holeDiameterMm: 4, bandThicknessMm: 2 },
      ],
    },
    questionsKo: [],
    warnings: [
      {
        code: 'DIMENSIONS_APPROXIMATE',
        message: '생성 모델의 세부 치수는 정확하지 않을 수 있어요.',
      },
    ],
    subjectKo: '아기 고양이 피규어',
    ...overrides,
  };
}

/** 테스트용 키링 구멍 해석: 새로 만들기, 가장 긴 변 40mm, 키링 구멍(자리는 서버가 정함, S15P31D110-371) */
export function keyringHoleInterpretation(
  overrides: Partial<ModelInterpretation> = {},
): ModelInterpretation {
  return interpretation({
    interpretationId: 'int_keyring_hole',
    summaryKo:
      '앉아 있는 아기 고양이 피규어를 새로 만들고, 가장 긴 변을 40mm로 맞춘 뒤 키링 구멍을 뚫어요.',
    plan: {
      generative: {
        mode: 'GENERATE',
        promptEn: 'A cute baby cat figurine sitting.',
        subject: 'baby cat figurine',
      },
      operations: [
        { op: 'RESIZE', axis: 'LONGEST', targetMm: 40, keepProportions: true },
        { op: 'KEYRING_HOLE' },
      ],
    },
    ...overrides,
  });
}

/** 테스트용 키링 구멍 작업: keyringHoleInterpretation을 그대로 접수한 새로 만들기 */
export function keyringHoleJob(overrides: Partial<ModelJob> = {}): ModelJob {
  return modelJob({
    plan: {
      generative: {
        mode: 'GENERATE',
        promptEn: 'A cute baby cat figurine sitting.',
        subject: 'baby cat figurine',
      },
      operations: [{ op: 'KEYRING_HOLE' }],
    },
    ...overrides,
  });
}

/** 테스트용 정밀 편집 연산: 윗면 가운데에 지름 5mm 구멍을 끝까지 (와이어프레임 EditUploaded) */
export const HOLE_THROUGH = {
  op: 'HOLE',
  face: 'TOP',
  diameterMm: 5,
  through: true,
} as const;

/** 테스트용 정밀 편집 해석 (올린 파일 bracket_v3.stl에 구멍) */
export function holeInterpretation(
  overrides: Partial<ModelInterpretation> = {},
): ModelInterpretation {
  return interpretation({
    interpretationId: 'int_hole',
    kind: 'PRECISE_EDIT',
    summaryKo: '윗면 가운데에 지름 5mm 구멍을 끝까지 뚫어요.',
    plan: { generative: null, operations: [{ ...HOLE_THROUGH }] },
    warnings: [],
    subjectKo: '브래킷',
    ...overrides,
  });
}

/** 테스트용 정밀 편집 작업: 올린 파일 fil_1에 구멍, 접수 05:14:52 · 시작 05:15:00 */
export function holeJob(overrides: Partial<ModelJob> = {}): ModelJob {
  return modelJob({
    kind: 'PRECISE_EDIT',
    status: 'WAITING_CPU',
    plan: { generative: null, operations: [{ ...HOLE_THROUGH }] },
    output: { minWallMm: 0.6 },
    sourceFileId: 'fil_1',
    createdAt: '2026-11-03T05:14:52.000Z',
    updatedAt: '2026-11-03T05:14:52.000Z',
    ...overrides,
  });
}

/** 테스트용 다 만든 정밀 편집: 시작 05:15:00, 끝 05:15:08 (8초), 판정 PASS · 고친 것 없음 */
export function succeededHoleJob(
  overrides: Partial<Omit<ModelJob, 'result'>> = {},
  result: ModelJobResult = jobResult({
    mesh: {
      bboxMm: { x: 84, y: 42.5, z: 31.2 },
      volumeMm3: 37_802.4,
      triangleCount: 12_000,
      isWatertight: true,
      components: 1,
    },
    dfmPreview: { verdict: 'PASS', unmeasured: ['MIN_FEATURE'], checks: [] },
    warnings: [],
  }),
) {
  const job = holeJob({
    status: 'SUCCEEDED',
    startedAt: '2026-11-03T05:15:00.000Z',
    updatedAt: '2026-11-03T05:15:08.000Z',
    finishedAt: '2026-11-03T05:15:08.000Z',
    ...overrides,
  });
  return { ...job, result };
}
