import { isComplexFailure } from '../dfm/complex-model';
import type { analysisJobs, meshAnalyses, uploadedFiles } from '../db/schema';
import { ANALYZER_VERSION } from './analysis-request';
import type { AnalysisResponse, analysisNoticeCodes } from './files.schema';

type UploadedFile = typeof uploadedFiles.$inferSelect;
type AnalysisJob = typeof analysisJobs.$inferSelect;
type MeshAnalysis = typeof meshAnalyses.$inferSelect;
type NoticeCode = (typeof analysisNoticeCodes)[number];

/** 고객 재분석 한도: 파일당 최근 24시간 3번 (docs/api.md 3장) */
export const DAILY_CUSTOMER_RETRIES = 3;
const SLOW_AFTER_MS = 60_000;

/** 분석 응답을 만드는 데 필요한 행 */
export type AnalysisState = {
  file: UploadedFile;
  /** 가장 최근 작업 (current_analysis_job_id) */
  current: AnalysisJob | null;
  /** 성공 작업과 결과, 작업 완료 시각이 최근인 순 (ERD 3.6 "최근") */
  successes: { job: AnalysisJob; mesh: MeshAnalysis }[];
  /** 최근 24시간 고객 재분석 수 */
  recentRetries: number;
};
export type Viewer = 'GUEST' | 'CUSTOMER' | 'STAFF';

// docs/api.md 3장 고객 안내 표. 비회원은 로그인·가져오기 안내가 붙은 문구 (없으면 회원 문구)
const NOTICES: Record<NoticeCode, { member: string; guest?: string }> = {
  SLOW: {
    member:
      '평소보다 오래 걸리고 있어요. 화면을 닫아도 분석은 계속되고, 견적 목록에서 이어서 볼 수 있어요',
  },
  ANALYSIS_FAILED: {
    member:
      '분석하지 못했어요. 다시 분석하거나(하루 3번), 그대로 검토를 요청할 수 있어요',
    guest:
      '분석하지 못했어요. 다시 분석하거나(하루 3번), 로그인하고 이 파일을 가져온 뒤 검토를 요청할 수 있어요',
  },
  COMPLEX_MODEL: {
    member:
      '모델이 복잡하여 운영자 검토가 필요해요. 검토를 요청하면 운영자가 확인해요',
    guest:
      '모델이 복잡하여 운영자 검토가 필요해요. 로그인하고 이 파일을 가져온 뒤 검토를 요청하면 운영자가 확인해요',
  },
  PARSE_ERROR: {
    member: '파일을 읽을 수 없어요. 파일을 확인해 다시 올려주세요',
    guest:
      '파일을 읽을 수 없어요. 파일을 확인해 다시 올려주세요. 읽지 못한 파일도 비회원 파일 20개에 포함돼요',
  },
  REPAIR_FAILED: {
    member: '자동 견적이 어려운 형상이에요. 검토를 요청하면 운영자가 확인해요',
    guest:
      '자동 견적이 어려운 형상이에요. 로그인하고 이 파일을 가져온 뒤 검토를 요청하면 운영자가 확인해요',
  },
};

/**
 * 계산 가능한 결과 = 현재 분석기 버전으로 성공했고 수리에 실패하지 않은 결과 중 가장 최근 (ERD 3.6).
 * 옛 버전 결과는 재분석 전까지 쓰지 않는다 (견적 선택 규칙과 같음, quote-analysis.ts)
 */
export function computableOf(state: AnalysisState) {
  return state.successes.find(
    (s) =>
      s.mesh.repairStatus !== 'FAILED' &&
      s.mesh.analyzerVersion === ANALYZER_VERSION,
  );
}

/** 옛 분석기 버전으로 끝난 성공 작업. 다시 분석하면 현재 버전으로 잰다 */
function outdated(job: AnalysisJob | null): boolean {
  return (
    job?.status === 'SUCCEEDED' && job.analyzerVersion !== ANALYZER_VERSION
  );
}

/**
 * 고객 재분석 대상: 계산 가능한 결과가 없고, 워커 오류·대기 시간 초과로 실패했거나 옛 버전으로만 분석됨 (ERD 3.12).
 * 시간 · 메모리 상한으로 끝나지 않은 복잡한 모델은 다시 분석해도 같아 제외하고 검토 요청으로 안내한다.
 * 하루 한도는 따로 본다
 */
export function customerRetryable(state: AnalysisState): boolean {
  const reason = state.current?.failureReason;
  const failed =
    state.current?.status === 'FAILED' &&
    (reason === 'WORKER_ERROR' || reason === 'QUEUE_TIMEOUT') &&
    !isComplexFailure(state.current);
  return (failed || outdated(state.current)) && !computableOf(state);
}

export function isActive(job: AnalysisJob | null): boolean {
  return job?.status === 'QUEUED' || job?.status === 'RUNNING';
}

function noticeOf(current: AnalysisJob | null, now: number): NoticeCode | null {
  switch (current?.status) {
    case 'QUEUED':
    case 'RUNNING':
      return now - current.queuedAt.getTime() > SLOW_AFTER_MS ? 'SLOW' : null;
    case 'FAILED':
      if (current.failureReason === 'PARSE_ERROR') return 'PARSE_ERROR';
      return isComplexFailure(current) ? 'COMPLEX_MODEL' : 'ANALYSIS_FAILED';
    // 성공했는데 계산 가능한 결과가 없으면 수리 실패. 옛 버전 결과뿐이면 다시 분석하라고 안내
    case 'SUCCEEDED':
      return outdated(current) ? 'ANALYSIS_FAILED' : 'REPAIR_FAILED';
    default:
      return null;
  }
}

function noticeMessage(code: NoticeCode, viewer: Viewer): string {
  const text = NOTICES[code];
  return viewer === 'GUEST' ? (text.guest ?? text.member) : text.member;
}

/** numeric 컬럼은 문자열로 온다 */
const num = (value: string | null | undefined) =>
  value === null || value === undefined ? null : Number(value);

/** 분석 응답 (docs/api.md 3장 GET /files/{fileId}/analysis) */
export function analysisView(
  state: AnalysisState,
  viewer: Viewer,
  now = Date.now(),
): AnalysisResponse {
  const { file, current } = state;
  const computable = computableOf(state);
  const mesh = (computable ?? state.successes[0])?.mesh;
  const x = num(mesh?.bboxXMm);
  const y = num(mesh?.bboxYMm);
  const z = num(mesh?.bboxZMm);
  const code = computable ? null : noticeOf(current, now);
  return {
    status: current?.status ?? null,
    attempts: current?.attempts ?? null,
    failureReason: current?.failureReason ?? null,
    measuredTarget: mesh?.measuredTarget ?? null,
    repairStatus: mesh?.repairStatus ?? null,
    bboxMm: x === null || y === null || z === null ? null : { x, y, z },
    volumeMm3: num(mesh?.volumeMm3),
    surfaceAreaMm2: num(mesh?.surfaceAreaMm2),
    overhangRatio: num(mesh?.overhangRatio),
    isWatertight: mesh?.isWatertight ?? null,
    isManifold: mesh?.isManifold ?? null,
    hasSelfIntersection: mesh?.hasSelfIntersection ?? null,
    computable: computable !== undefined,
    notice: code ? { code, message: noticeMessage(code, viewer) } : null,
    canRetry:
      viewer !== 'STAFF' &&
      !file.deletedAt &&
      file.storageKey !== null &&
      customerRetryable(state) &&
      state.recentRetries < DAILY_CUSTOMER_RETRIES,
    ...(viewer === 'STAFF' ? { reused: current?.reused ?? false } : {}),
  };
}
