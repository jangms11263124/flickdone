import { NETWORK_ERROR, isApiError } from '@/lib/api';
import type { FileAnalysis } from '../api/files-api';
import { RATE_LIMITED_MESSAGE } from './upload-error-message';

/** 하루 3번을 다 썼을 때 (429 REANALYZE_LIMIT, 또는 다시 분석할 수 있던 실패인데 canRetry가 꺼짐) */
export const REANALYZE_LIMIT_MESSAGE =
  '오늘은 더 분석할 수 없어요. 내일 다시 하거나 다른 파일로 바꿔주세요.';
export const NOT_RETRYABLE_MESSAGE =
  '이 파일은 다시 분석할 수 없어요. 파일을 다시 올리거나 빼주세요.';
export const DELETED_MESSAGE =
  '삭제된 파일이에요. 빼고 다른 파일을 올려주세요.';
const TRY_AGAIN = '다시 분석하지 못했어요. 잠시 후 다시 시도해주세요.';

/** 다시 분석을 보내지 못했을 때 화면이 할 일 */
export type ReanalyzeFailure =
  /** 이미 분석 중이다(다른 탭에서 보냄 등). 문구 없이 분석 중으로 보인다 */
  | { kind: 'analyzing' }
  /**
   * 고객 문구. final이면 다시 눌러도 같아 버튼을 거두고, 서버 상태가 화면과 달라 분석 상태를 다시 읽는다.
   * final이 아니면(연결 · 잠깐 한도) 버튼을 두어 다시 누를 수 있다
   */
  | { kind: 'message'; message: string; final: boolean };

const message = (text: string, final: boolean): ReanalyzeFailure => ({
  kind: 'message',
  message: text,
  final,
});

/**
 * POST /files/{fileId}/reanalyze 실패를 할 일로 바꾼다 (docs/api.md 3장 reanalyze 에러).
 * 판정 순서: 사양서 404 → 삭제 410 → 진행 중 409 → 대상 아님 409 → 하루 3번 429
 */
export function reanalyzeFailure(error: unknown): ReanalyzeFailure {
  if (!isApiError(error)) return message(TRY_AGAIN, false);
  switch (error.code) {
    case 'ANALYSIS_IN_PROGRESS':
      return { kind: 'analyzing' };
    // 이미 결과가 생겼거나(다른 탭에서 다시 분석함) 파일을 읽지 못한 경우
    case 'ANALYSIS_NOT_RETRYABLE':
      return message(NOT_RETRYABLE_MESSAGE, true);
    case 'RATE_LIMITED':
      return error.details.reason === 'REANALYZE_LIMIT'
        ? message(REANALYZE_LIMIT_MESSAGE, true)
        : message(RATE_LIMITED_MESSAGE, false);
    case 'FILE_DELETED':
      return message(DELETED_MESSAGE, true);
    case NETWORK_ERROR:
      return message(
        '서버에 연결할 수 없어요. 연결을 확인하고 다시 시도해주세요.',
        false,
      );
  }
  // 사양서 파일(404) · 다른 사람 파일(403)처럼 다시 눌러도 같은 거절
  if ([403, 404, 410].includes(error.status))
    return message(NOT_RETRYABLE_MESSAGE, true);
  return message(TRY_AGAIN, false);
}

/**
 * 미리보기 칸의 분석 안내 문구. 서버 문구(notice.message)를 쓰되, 다시 분석할 수 있던 실패인데
 * 지금은 할 수 없으면(하루 3번을 다 씀) "다시 분석하거나"가 맞지 않아 한도 안내로 바꾼다
 */
export function analysisNoticeText(analysis: FileAnalysis | undefined) {
  const notice = analysis?.notice;
  if (!notice) return null;
  if (notice.code === 'ANALYSIS_FAILED' && !analysis.canRetry)
    return REANALYZE_LIMIT_MESSAGE;
  return notice.message;
}
