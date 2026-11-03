import type { ModelInterpretation } from '../api/contract';
import type { ModelJob } from '../api/model-jobs-api';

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
