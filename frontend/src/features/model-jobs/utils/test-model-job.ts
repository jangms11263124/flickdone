import type { ModelInterpretation } from '../api/contract';
import type { ModelJob, ModelJobResult } from '../api/model-jobs-api';

/** 테스트용 작업: "앉아 있는 아기 고양이 키링" 새로 만들기, 가장 긴 변 40mm, 고리 구멍 4mm (docs/api.md 14장 응답 형식) */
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

/** 테스트용 해석 (계약 3장 응답 예시와 같은 모양) */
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
