/**
 * 측정을 끝까지 못 한 복잡한 모델 (COMPLEX_MODEL). 거부하지 않고 운영자 검토로 보낸다.
 * 분석기는 측정 단계 전체를 90초, 워커는 분석 한 번을 240초까지만 돌린다 (docs/ai/complex-model-review.md).
 * 시간 · 메모리 상한은 출력할 수 없다는 뜻이 아니라서 실패(ANALYSIS_FAILED)와 나눈다.
 */

/** 시간 · 메모리 상한 사유 접미사. 워커 `results.py` RESOURCE_LIMIT_SUFFIXES와 같게 둔다 */
export const RESOURCE_LIMIT_SUFFIXES = [
  '_TIME_LIMIT',
  '_TIMEOUT',
  '_MEMORY_LIMIT',
  '_MEMORY_ESTIMATE_LIMIT',
  '_DEADLINE_EXCEEDED',
] as const;

/** 핀 분리를 시간 · 후보 수 상한으로 포기한 사유 (AI local_wall · wall_pins) */
export const PIN_LIMIT_REASONS: readonly string[] = [
  'PIN_TIME_LIMIT',
  'PIN_CANDIDATE_LIMIT',
];

/**
 * 워커가 형상 분석을 끝내지 못하고 남긴 실패 코드(`analysis_jobs.last_error`) 중 복잡한 모델인 것.
 * MODEL_TOO_COMPLEX: 메시 검사 상한 · 분석 기한(240초) 초과. ANALYZER_MEMORY_LIMIT: 단독 실행(5GiB)에서도 메모리 초과
 */
export const COMPLEX_FAILURE_CODES: readonly string[] = [
  'MODEL_TOO_COMPLEX',
  'ANALYZER_MEMORY_LIMIT',
];

export function isResourceLimit(code: string | null | undefined): boolean {
  return (
    typeof code === 'string' &&
    RESOURCE_LIMIT_SUFFIXES.some((suffix) => code.endsWith(suffix))
  );
}

/** 끝난(FAILED) 분석 작업이 복잡한 모델 때문에 실패했는지. 재시도 대기 중인 작업의 코드는 보지 않는다 */
export function isComplexFailure(
  job: { status: string; lastError: string | null } | null | undefined,
): boolean {
  return (
    job?.status === 'FAILED' &&
    job.lastError !== null &&
    COMPLEX_FAILURE_CODES.includes(job.lastError)
  );
}
