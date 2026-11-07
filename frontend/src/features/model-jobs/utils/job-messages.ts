import { NETWORK_ERROR, isApiError } from '@/lib/api';
import { RATE_LIMITED_MESSAGE } from '@/features/files/utils/upload-error-message';
import type { ModelInterpretation } from '../api/contract';
import type { ModelJob, ModelJobFailure } from '../api/model-jobs-api';

export type FailureCopy = { title: string; action: string };

const NETWORK_MESSAGE =
  '서버에 연결할 수 없어요. 연결을 확인하고 다시 시도해주세요.';

/** 실패 코드별 문구 (계약 7.2). 서버 message 대신 화면 문구를 쓴다 */
const FAILURE_COPY: Record<string, FailureCopy> = {
  SOURCE_UNREADABLE: {
    title: '원본 파일을 읽지 못했어요',
    action: '파일을 다시 올려주세요.',
  },
  PLAN_INVALID: {
    title: '만들 수 없는 치수예요',
    action: '크기나 구멍 치수를 바꿔주세요.',
  },
  OPERATION_FAILED: {
    title: '구멍이나 고리를 넣지 못했어요',
    action: '위치나 크기를 바꿔주세요.',
  },
  NOT_REPAIRABLE: {
    title: '출력할 수 있는 모양으로 다듬지 못했어요',
    action: '다시 만들거나 글을 바꿔주세요.',
  },
  OUT_OF_BUILD_VOLUME: {
    title: '출력 장비보다 커요',
    action: '크기를 줄여주세요.',
  },
  OUTPUT_TOO_LARGE: {
    title: '모양이 너무 복잡해요',
    action: '더 단순한 모양으로 다시 적어주세요.',
  },
  GENERATION_FAILED: {
    title: '모양을 만들지 못했어요',
    action: '다시 만들어주세요.',
  },
  // 할 일은 서버 문구가 없을 때만 쓴다 (failureCopy의 TIMEOUT)
  TIMEOUT: {
    title: '시간 안에 만들지 못했어요',
    action: '잠시 후 다시 만들어주세요.',
  },
  WORKER_LOST: {
    title: '만드는 중에 멈췄어요',
    action: '다시 만들어주세요.',
  },
};

/** 정밀 편집에서 수치로 풀리는 실패: 치수 범위 · 구멍 · 고리를 넣지 못함 · 장비보다 큼 (계약 7.2) */
const PRECISE_VALUE_FAILURES = new Set([
  'PLAN_INVALID',
  'OPERATION_FAILED',
  'OUT_OF_BUILD_VOLUME',
]);

/**
 * 수치만 고치면 되는 실패인지 (BE 화면 흐름 문서 ⑥ "문장 · 수치 고치기").
 * - 새로 만들기 · 형태 편집: 확인 카드로 돌아가 크기 · 키링 고리 값을 고친다. 그 값이 없는 작업은 돌려보내지 않는다
 * - 정밀 편집: 수치 고치기 카드(PreciseValues)로 크기 · 구멍 · 고리 치수를 고친다 (S15P31D110-235).
 *   위치를 바꿔야 하면 입력창에 새로 적는다
 */
export function canEditValues(
  failure: ModelJobFailure,
  job: Pick<ModelJob, 'kind' | 'plan'>,
): boolean {
  if (job.kind === 'PRECISE_EDIT') {
    return (
      PRECISE_VALUE_FAILURES.has(failure.code) &&
      (job.plan.operations ?? []).length > 0
    );
  }
  const size = job.kind === 'GENERATE';
  const keyring = (job.plan.operations ?? []).some(
    (op) => op.op === 'KEYRING_LOOP',
  );
  switch (failure.code) {
    // 생성형 결과는 자동으로 줄이므로 크기를 직접 키운 경우만 온다 (계약 7.2)
    case 'OUT_OF_BUILD_VOLUME':
      return size;
    case 'OPERATION_FAILED':
      return keyring;
    case 'PLAN_INVALID':
      return size || keyring;
    default:
      return false;
  }
}

export function failureCopy(failure: ModelJobFailure): FailureCopy {
  // 대기열에서 GPU를 쓰기 전에 마감이 지난 경우와 처리 중 시간 초과를 BE가 문구로 나눠 보낸다(계약 4.1).
  // 응답에 failure.details가 열리면(계약 7.2) 그 값으로 화면 문구를 나누고, 그 전까지는 서버 문구를 쓴다
  if (failure.code === 'TIMEOUT' && failure.message.trim()) {
    return { title: FAILURE_COPY.TIMEOUT.title, action: failure.message };
  }
  return (
    FAILURE_COPY[failure.code] ?? {
      title: '모양을 만들지 못했어요',
      action: failure.retryable
        ? '다시 만들어주세요.'
        : '글을 바꿔 다시 적어주세요.',
    }
  );
}

/** 글 해석 실패 (POST /model-jobs/interpret). 다시 보내도 풀리지 않는 실패는 할 일을 따로 알린다 */
export function interpretErrorMessage(error: unknown): string {
  if (isApiError(error, 'RATE_LIMITED')) return '잠시 후 다시 보내주세요.';
  if (
    isApiError(error, 'LOGIN_REQUIRED') ||
    isApiError(error, 'UNAUTHORIZED') ||
    isApiError(error, 'FORBIDDEN')
  ) {
    return '고객 계정으로 로그인해주세요.';
  }
  if (isApiError(error, NETWORK_ERROR)) return NETWORK_MESSAGE;
  return '글을 읽지 못했어요. 다시 보내주세요.';
}

/**
 * 접수한 생성형 단계가 받은 해석과 맞지 않음: 400 VALIDATION_FAILED의 `details.fields[].path`가 `interpretationId`
 * (docs/api.md 14장 POST /model-jobs, S15P31D110-258). 배포 전에 받은 해석이나 서명 키를 바꾼 뒤에 생긴다.
 * 확인 카드 값을 고쳐도 풀리지 않아 글을 다시 해석해야 한다
 */
export function isInterpretationMismatch(error: unknown): boolean {
  if (!isApiError(error, 'VALIDATION_FAILED')) return false;
  const { fields } = error.details;
  return (
    Array.isArray(fields) &&
    fields.some(
      (field: unknown) =>
        typeof field === 'object' &&
        field !== null &&
        'path' in field &&
        field.path === 'interpretationId',
    )
  );
}

/**
 * 작업 접수 실패 (docs/api.md 14장 POST /model-jobs 에러). precise: 정밀 편집(크기 · 구멍 · 고리 치수)을 접수했는지
 */
export function createJobErrorMessage(error: unknown, precise = false): string {
  if (isApiError(error, 'MODEL_JOB_IN_PROGRESS')) {
    return '만들고 있는 모양이 있어요. 다 만든 뒤 다시 만들어주세요.';
  }
  if (isApiError(error, 'RATE_LIMITED')) {
    switch (error.details.reason) {
      case 'RATE_LIMIT':
        return '한 시간에 10번까지 만들 수 있어요. 잠시 후 다시 만들어주세요.';
      // GPU 대기열 10건 (이유 문장은 붙이지 않는다, 토스 라이팅)
      case 'QUEUE_FULL':
        return '잠시 후 다시 만들어주세요.';
      default:
        return RATE_LIMITED_MESSAGE;
    }
  }
  if (isInterpretationMismatch(error)) return '글을 다시 보내주세요.';
  if (isApiError(error, 'VALIDATION_FAILED')) {
    return precise
      ? '치수를 다시 확인해주세요.'
      : '크기와 고리 치수를 다시 확인해주세요.';
  }
  if (
    isApiError(error, 'NOT_FOUND') ||
    isApiError(error, 'FILE_DELETED') ||
    isApiError(error, 'FILE_INVALID')
  ) {
    return '원본 파일을 쓸 수 없어요. 파일을 다시 올려주세요.';
  }
  if (
    isApiError(error, 'LOGIN_REQUIRED') ||
    isApiError(error, 'UNAUTHORIZED') ||
    isApiError(error, 'FORBIDDEN')
  ) {
    return '고객 계정으로 로그인해주세요.';
  }
  if (isApiError(error, NETWORK_ERROR)) return NETWORK_MESSAGE;
  return '만들기를 시작하지 못했어요. 잠시 후 다시 시도해주세요.';
}

/** 그만 만들기 실패. 이미 끝난 작업(409 MODEL_JOB_FINISHED)은 오류로 보이지 않고 다시 조회한다 */
export function cancelJobErrorMessage(error: unknown): string {
  if (isApiError(error, NETWORK_ERROR)) return NETWORK_MESSAGE;
  return '그만두지 못했어요. 다시 시도해주세요.';
}

/**
 * '이 모양으로 진행' · '견적에 수정 N 쓰기' 실패: 결과 등록(accept, S15P31D110-175) · 품목 추가(docs/api.md POST /quotes/{quoteNo}/items) ·
 * 품목 파일 바꾸기(replace, BE 요청 제안).
 * 같은 코드라도 어느 단계에서 났는지(step)에 따라 할 일이 달라 나눈다
 */
export function acceptErrorMessage(
  error: unknown,
  step: 'accept' | 'add' | 'replace',
): string {
  if (isApiError(error, 'NOT_FOUND')) {
    return step === 'accept'
      ? '만든 모양을 찾지 못했어요.'
      : '견적을 찾지 못했어요. 새로고침해주세요.';
  }
  if (isApiError(error, 'QUOTE_NOT_EDITABLE')) {
    return '이미 견적을 받은 요청이에요.';
  }
  // 결과 파일이 저장소에 없으면 다시 눌러도 같다 (docs/api.md 14장 accept 410)
  if (isApiError(error, 'MODEL_JOB_RESULT_GONE')) {
    return '만든 모양 파일이 없어요. 같은 글로 다시 만들어주세요.';
  }
  if (isApiError(error, 'MODEL_JOB_NOT_SUCCEEDED')) {
    return '다 만든 뒤 다시 눌러주세요.';
  }
  // 품목 번호 99 초과 (docs/api.md POST /quotes/{quoteNo}/items)
  if (step === 'add' && isApiError(error, 'VALIDATION_FAILED')) {
    return '모델은 99개까지 넣을 수 있어요.';
  }
  if (isApiError(error, 'FILE_NOT_READY')) {
    return '파일을 준비하고 있어요. 잠시 후 다시 눌러주세요.';
  }
  if (isApiError(error, 'RATE_LIMITED')) return RATE_LIMITED_MESSAGE;
  if (isApiError(error) && (error.status === 401 || error.status === 403)) {
    return '다시 로그인해주세요.';
  }
  if (isApiError(error, NETWORK_ERROR)) return NETWORK_MESSAGE;
  return step === 'replace'
    ? '견적에 쓰지 못했어요. 다시 시도해주세요.'
    : '견적에 넣지 못했어요. 다시 시도해주세요.';
}

/** 미리보기 주소를 받지 못함 (preview-url, S15P31D110-175) */
export function previewErrorMessage(error: unknown): string {
  if (isApiError(error, NETWORK_ERROR)) return NETWORK_MESSAGE;
  if (isApiError(error, 'MODEL_JOB_RESULT_GONE')) {
    return '미리보기 파일이 없어요. 같은 글로 다시 만들어주세요.';
  }
  return '미리보기를 불러오지 못했어요. 다시 시도해주세요.';
}

/** 작업을 불러오지 못함 (조회 · 변경 신호 연결) */
export function loadJobErrorMessage(error: unknown): string {
  if (isApiError(error, 'NOT_FOUND')) return '만들던 모양을 찾지 못했어요.';
  // 갱신까지 실패한 로그인 만료 · 고객이 아닌 계정은 다시 불러와도 풀리지 않는다
  if (isApiError(error) && (error.status === 401 || error.status === 403)) {
    return '다시 로그인해주세요.';
  }
  if (isApiError(error, NETWORK_ERROR)) return NETWORK_MESSAGE;
  return '진행 상황을 불러오지 못했어요. 다시 시도해주세요.';
}

/**
 * 모양이 아니라 제작 조건을 적은 글인지 (해석 UNSUPPORTED의 COLOR_IS_MATERIAL · ORDER_OPTION).
 * 모델이 없는 첫 화면은 이 글을 조건 글로 들고 있다가 견적의 요청 글로 넘긴다 (docs/screens.md 5장 37번, S15P31D110-236)
 */
export function isConditionText(
  interpretation: Pick<ModelInterpretation, 'kind' | 'warnings'>,
): boolean {
  const code = interpretation.warnings[0]?.code;
  return (
    interpretation.kind === 'UNSUPPORTED' &&
    (code === 'COLOR_IS_MATERIAL' || code === 'ORDER_OPTION')
  );
}
