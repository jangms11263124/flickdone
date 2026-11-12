import { describe, expect, it } from 'vitest';
import { ApiError, NETWORK_ERROR } from '@/lib/api';
import { RATE_LIMITED_MESSAGE } from '@/features/files/utils/upload-error-message';
import {
  acceptErrorMessage,
  canEditValues,
  cancelJobErrorMessage,
  createJobErrorMessage,
  failureCopy,
  interpretErrorMessage,
  isInterpretationMismatch,
  loadJobErrorMessage,
  previewErrorMessage,
} from './job-messages';
import { holeJob, keyringHoleJob, modelJob } from './test-model-job';

const error = (status: number, code: string, details = {}) =>
  new ApiError(status, code, code, details);

describe('failureCopy', () => {
  it('실패 코드별 문구를 쓰고 서버 message는 쓰지 않는다', () => {
    expect(
      failureCopy({
        code: 'NOT_REPAIRABLE',
        message: '서버 문구',
        retryable: true,
        details: {},
      }),
    ).toEqual({
      title: '출력할 수 있는 모양으로 다듬지 못했어요',
      action: '다시 만들거나 글을 바꿔주세요.',
    });
    expect(
      failureCopy({
        code: 'TIMEOUT',
        message: '',
        retryable: true,
        details: {},
      }).title,
    ).toBe('시간 안에 만들지 못했어요');
  });

  it('시간 초과는 대기열 · 처리 중을 나눈 서버 문구를 할 일로 쓴다(없으면 화면 문구)', () => {
    expect(
      failureCopy({
        code: 'TIMEOUT',
        message: '대기 중인 작업이 많아 시간 안에 시작하지 못했어요',
        retryable: true,
        details: {},
      }),
    ).toEqual({
      title: '시간 안에 만들지 못했어요',
      action: '대기 중인 작업이 많아 시간 안에 시작하지 못했어요',
    });
    expect(
      failureCopy({
        code: 'TIMEOUT',
        message: ' ',
        retryable: true,
        details: {},
      }).action,
    ).toBe('잠시 후 다시 만들어주세요.');
    // 다른 코드는 서버 문구를 쓰지 않는다
    expect(
      failureCopy({
        code: 'GENERATION_FAILED',
        message: '서버 문구',
        retryable: true,
        details: {},
      }).action,
    ).toBe('다시 만들어주세요.');
  });

  it('모르는 코드는 다시 할 수 있는지에 따라 할 일을 고른다', () => {
    expect(
      failureCopy({
        code: 'NEW_CODE',
        message: '',
        retryable: true,
        details: {},
      }),
    ).toEqual({
      title: '모양을 만들지 못했어요',
      action: '다시 만들어주세요.',
    });
    expect(
      failureCopy({
        code: 'NEW_CODE',
        message: '',
        retryable: false,
        details: {},
      }).action,
    ).toBe('글을 바꿔 다시 적어주세요.');
  });
});

describe('canEditValues', () => {
  const failure = (code: string) => ({
    code,
    message: '',
    retryable: false,
    details: {},
  });
  const editShape = modelJob({
    kind: 'SHAPE_EDIT',
    plan: { generative: null, operations: [] },
  });

  it('확인 카드가 고칠 수 있는 값(새로 만들기 크기 · 키링 고리)일 때만', () => {
    expect(canEditValues(failure('OUT_OF_BUILD_VOLUME'), modelJob())).toBe(
      true,
    );
    expect(canEditValues(failure('PLAN_INVALID'), modelJob())).toBe(true);
    expect(canEditValues(failure('OPERATION_FAILED'), modelJob())).toBe(true);

    // 편집 작업의 크기 · 구멍은 확인 카드에 칸이 없다
    expect(canEditValues(failure('OUT_OF_BUILD_VOLUME'), editShape)).toBe(
      false,
    );
    expect(canEditValues(failure('PLAN_INVALID'), editShape)).toBe(false);
    expect(canEditValues(failure('OPERATION_FAILED'), editShape)).toBe(false);
    expect(canEditValues(failure('GENERATION_FAILED'), modelJob())).toBe(false);
  });

  it('정밀 편집은 수치 고치기 카드로 크기 · 구멍 · 고리 치수 실패를 고친다 (S15P31D110-235)', () => {
    const precise = holeJob();
    expect(canEditValues(failure('OUT_OF_BUILD_VOLUME'), precise)).toBe(true);
    expect(canEditValues(failure('PLAN_INVALID'), precise)).toBe(true);
    expect(canEditValues(failure('OPERATION_FAILED'), precise)).toBe(true);
    expect(canEditValues(failure('NOT_REPAIRABLE'), precise)).toBe(false);
    expect(
      canEditValues(
        failure('PLAN_INVALID'),
        holeJob({ plan: { generative: null, operations: [] } }),
      ),
    ).toBe(false);
  });
});

describe('interpretErrorMessage', () => {
  it('요청 한도 · 로그인 · 연결은 할 일을 따로 알린다', () => {
    expect(interpretErrorMessage(error(429, 'RATE_LIMITED'))).toBe(
      '잠시 후 다시 보내주세요.',
    );
    expect(interpretErrorMessage(error(401, 'LOGIN_REQUIRED'))).toBe(
      '고객 계정으로 로그인해주세요.',
    );
    expect(interpretErrorMessage(error(0, NETWORK_ERROR))).toBe(
      '서버에 연결할 수 없어요. 연결을 확인하고 다시 시도해주세요.',
    );
    expect(interpretErrorMessage(error(503, 'AI_UNAVAILABLE'))).toBe(
      '글을 읽지 못했어요. 다시 보내주세요.',
    );
  });
});

describe('createJobErrorMessage', () => {
  it('진행 중 작업 · 호출 한도 · 대기열 · 원본 파일 · 연결 실패', () => {
    expect(createJobErrorMessage(error(409, 'MODEL_JOB_IN_PROGRESS'))).toBe(
      '만들고 있는 모양이 있어요. 다 만든 뒤 다시 만들어주세요.',
    );
    expect(
      createJobErrorMessage(
        error(429, 'RATE_LIMITED', { reason: 'RATE_LIMIT' }),
      ),
    ).toBe('한 시간에 10번까지 만들 수 있어요. 잠시 후 다시 만들어주세요.');
    expect(
      createJobErrorMessage(
        error(429, 'RATE_LIMITED', { reason: 'QUEUE_FULL' }),
      ),
    ).toBe('잠시 후 다시 만들어주세요.');
    expect(createJobErrorMessage(error(429, 'RATE_LIMITED'))).toBe(
      RATE_LIMITED_MESSAGE,
    );
    expect(createJobErrorMessage(error(410, 'FILE_DELETED'))).toBe(
      '원본 파일을 쓸 수 없어요. 파일을 다시 올려주세요.',
    );
    expect(createJobErrorMessage(error(0, NETWORK_ERROR))).toBe(
      '서버에 연결할 수 없어요. 연결을 확인하고 다시 시도해주세요.',
    );
    expect(createJobErrorMessage(new Error('?'))).toBe(
      '만들기를 시작하지 못했어요. 잠시 후 다시 시도해주세요.',
    );
  });

  it('해석과 맞지 않으면 글을 다시 보내게 하고, 그 밖의 형식 오류는 치수를 확인하게 한다', () => {
    const mismatch = error(400, 'VALIDATION_FAILED', {
      fields: [
        {
          path: 'interpretationId',
          reason: '해석 결과와 다른 계획입니다. 문장을 다시 해석해 주세요',
        },
      ],
    });
    expect(isInterpretationMismatch(mismatch)).toBe(true);
    expect(createJobErrorMessage(mismatch)).toBe('글을 다시 보내주세요.');

    const range = error(400, 'VALIDATION_FAILED', {
      fields: [{ path: 'output.maxDimensionMm', reason: '5~200' }],
    });
    expect(isInterpretationMismatch(range)).toBe(false);
    expect(createJobErrorMessage(range)).toBe(
      '크기와 고리 치수를 다시 확인해주세요.',
    );
    expect(createJobErrorMessage(error(400, 'VALIDATION_FAILED'))).toBe(
      '크기와 고리 치수를 다시 확인해주세요.',
    );
  });

  it('VALIDATION_FAILED가 아니거나 fields 형식이 다르면 해석 대조 실패로 보지 않는다', () => {
    const field = { path: 'interpretationId', reason: '?' };
    expect(
      isInterpretationMismatch(
        error(409, 'IDEMPOTENCY_KEY_REUSED', { fields: [field] }),
      ),
    ).toBe(false);
    expect(
      isInterpretationMismatch(
        error(400, 'VALIDATION_FAILED', { fields: 'interpretationId' }),
      ),
    ).toBe(false);
    expect(
      isInterpretationMismatch(
        error(400, 'VALIDATION_FAILED', {
          fields: [null, 'interpretationId', { reason: '?' }],
        }),
      ),
    ).toBe(false);
    expect(isInterpretationMismatch(new Error('interpretationId'))).toBe(false);
  });
});

describe('그만두기 · 불러오기 실패', () => {
  it('없어진 작업과 그 밖을 나눈다', () => {
    expect(cancelJobErrorMessage(error(500, 'INTERNAL_ERROR'))).toBe(
      '그만두지 못했어요. 다시 시도해주세요.',
    );
    expect(loadJobErrorMessage(error(404, 'NOT_FOUND'))).toBe(
      '만들던 모양을 찾지 못했어요.',
    );
    expect(loadJobErrorMessage(error(401, 'UNAUTHORIZED'))).toBe(
      '다시 로그인해주세요.',
    );
    expect(loadJobErrorMessage(error(500, 'INTERNAL_ERROR'))).toBe(
      '진행 상황을 불러오지 못했어요. 다시 시도해주세요.',
    );
  });
});

describe('결과 등록 · 미리보기 실패 (S15P31D110-175 오류 코드)', () => {
  it('결과 파일이 없으면 다시 만들게, 다 만들지 않은 작업이면 다 만든 뒤', () => {
    expect(
      acceptErrorMessage(error(410, 'MODEL_JOB_RESULT_GONE'), 'accept'),
    ).toBe('만든 모양 파일이 없어요. 같은 글로 다시 만들어주세요.');
    expect(
      acceptErrorMessage(
        error(409, 'MODEL_JOB_NOT_SUCCEEDED', { status: 'CPU_RUNNING' }),
        'accept',
      ),
    ).toBe('다 만든 뒤 다시 눌러주세요.');
    expect(
      acceptErrorMessage(error(503, 'STORAGE_UNAVAILABLE'), 'replace'),
    ).toBe('견적에 쓰지 못했어요. 다시 시도해주세요.');
    expect(previewErrorMessage(error(410, 'MODEL_JOB_RESULT_GONE'))).toBe(
      '미리보기 파일이 없어요. 같은 글로 다시 만들어주세요.',
    );
    expect(previewErrorMessage(error(500, 'INTERNAL_ERROR'))).toBe(
      '미리보기를 불러오지 못했어요. 다시 시도해주세요.',
    );
  });
});

describe('정밀 편집 접수 실패', () => {
  it('치수 검증 실패는 크기 · 고리만이 아니라 치수 전체를 가리킨다', () => {
    expect(createJobErrorMessage(error(400, 'VALIDATION_FAILED'), true)).toBe(
      '치수를 다시 확인해주세요.',
    );
    expect(createJobErrorMessage(error(400, 'VALIDATION_FAILED'))).toBe(
      '크기와 고리 치수를 다시 확인해주세요.',
    );
  });
});

describe('키링 구멍을 내지 못한 실패 (S15P31D110-371)', () => {
  const failed = (operationIndex?: number) => ({
    code: 'OPERATION_FAILED',
    message: '키링 구멍을 낼 만큼 살이 있는 자리를 찾지 못했어요.',
    retryable: false,
    details: operationIndex === undefined ? {} : { operationIndex },
  });

  it('계획에 키링 구멍이 있으면 자리를 찾지 못했다고 알리고 키링을 끄게 한다', () => {
    const copy = {
      title: '키링 구멍을 낼 자리를 찾지 못했어요',
      action: '키링 없이 만들거나 문장을 바꿔주세요.',
    };
    expect(failureCopy(failed(), keyringHoleJob())).toEqual(copy);
    expect(failureCopy(failed(0), keyringHoleJob())).toEqual(copy);
    // 작업을 모르거나 다른 실패 코드면 코드별 문구 그대로
    expect(failureCopy(failed()).title).toBe('구멍이나 고리를 넣지 못했어요');
    expect(
      failureCopy({ ...failed(), code: 'NOT_REPAIRABLE' }, keyringHoleJob())
        .title,
    ).toBe('출력할 수 있는 모양으로 다듬지 못했어요');
    // 예전 고리 작업은 그대로
    expect(failureCopy(failed(), modelJob()).title).toBe(
      '구멍이나 고리를 넣지 못했어요',
    );
  });

  it('실패가 연산을 가리키지 않으면 넣지 못할 수 있는 다른 연산(구멍 · 고리)이 없을 때만 키링 구멍 탓', () => {
    const both = holeJob({
      plan: {
        generative: null,
        operations: [
          { op: 'HOLE', face: 'TOP', diameterMm: 5, through: true },
          { op: 'KEYRING_HOLE' },
        ],
      },
    });
    expect(failureCopy(failed(), both).title).toBe(
      '구멍이나 고리를 넣지 못했어요',
    );
  });

  it('실패가 다른 연산을 가리키면 그 연산의 문구', () => {
    const both = holeJob({
      plan: {
        generative: null,
        operations: [
          { op: 'HOLE', face: 'TOP', diameterMm: 5, through: true },
          { op: 'KEYRING_HOLE' },
        ],
      },
    });
    expect(failureCopy(failed(0), both).title).toBe(
      '구멍이나 고리를 넣지 못했어요',
    );
    expect(failureCopy(failed(1), both).title).toBe(
      '키링 구멍을 낼 자리를 찾지 못했어요',
    );
  });

  it('새로 만들기 · 형태 편집은 확인 카드로 돌아가 키링을 끌 수 있다', () => {
    expect(canEditValues(failed(), keyringHoleJob())).toBe(true);
    expect(
      canEditValues({ ...failed(), code: 'PLAN_INVALID' }, keyringHoleJob()),
    ).toBe(true);
    const shapeEdit = keyringHoleJob({
      kind: 'SHAPE_EDIT',
      plan: {
        generative: { mode: 'SHAPE_EDIT', promptEn: 'Curl the tail up.' },
        operations: [{ op: 'KEYRING_HOLE' }],
      },
    });
    expect(canEditValues(failed(), shapeEdit)).toBe(true);
    // 예전 고리도 그대로
    expect(canEditValues(failed(), modelJob())).toBe(true);
  });

  it('정밀 편집은 수치 고치기 카드에 키링을 끄는 칸이 없어 돌려보내지 않는다', () => {
    const holeOnly = holeJob({
      plan: { generative: null, operations: [{ op: 'KEYRING_HOLE' }] },
    });
    expect(canEditValues(failed(), holeOnly)).toBe(false);
    expect(
      canEditValues({ ...failed(), code: 'OUT_OF_BUILD_VOLUME' }, holeOnly),
    ).toBe(false);

    const withResize = holeJob({
      plan: {
        generative: null,
        operations: [
          { op: 'RESIZE', axis: 'Z', targetMm: 40 },
          { op: 'KEYRING_HOLE' },
        ],
      },
    });
    // 키링 구멍을 내지 못했으면 크기를 고쳐도 같다
    expect(canEditValues(failed(1), withResize)).toBe(false);
    // 크기 때문에 실패했으면 크기를 고친다
    expect(
      canEditValues({ ...failed(), code: 'OUT_OF_BUILD_VOLUME' }, withResize),
    ).toBe(true);
  });

  it('키링 고리를 보내지 않았으면 접수 검증 실패는 크기만 가리킨다', () => {
    expect(
      createJobErrorMessage(error(400, 'VALIDATION_FAILED'), false, false),
    ).toBe('크기를 다시 확인해주세요.');
    expect(
      createJobErrorMessage(error(400, 'VALIDATION_FAILED'), true, false),
    ).toBe('치수를 다시 확인해주세요.');
  });
});
