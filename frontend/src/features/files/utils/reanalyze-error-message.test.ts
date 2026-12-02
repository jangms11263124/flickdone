import { describe, expect, it } from 'vitest';
import { ApiError, NETWORK_ERROR } from '@/lib/api';
import { previewAnalysis } from '@/features/model-viewer/utils/test-preview';
import {
  DELETED_MESSAGE,
  NOT_RETRYABLE_MESSAGE,
  REANALYZE_LIMIT_MESSAGE,
  analysisNoticeText,
  reanalyzeFailure,
} from './reanalyze-error-message';
import { RATE_LIMITED_MESSAGE } from './upload-error-message';

const fail = (status: number, code: string, details = {}) =>
  reanalyzeFailure(new ApiError(status, code, code, details));

describe('reanalyzeFailure', () => {
  it('409 ANALYSIS_IN_PROGRESS는 문구 없이 분석 중으로 바꾼다', () => {
    expect(fail(409, 'ANALYSIS_IN_PROGRESS')).toEqual({ kind: 'analyzing' });
  });

  it('409 ANALYSIS_NOT_RETRYABLE은 다시 올리기 · 빼기를 안내하고 버튼을 거둔다', () => {
    expect(fail(409, 'ANALYSIS_NOT_RETRYABLE')).toEqual({
      kind: 'message',
      message: NOT_RETRYABLE_MESSAGE,
      final: true,
    });
  });

  it('429 REANALYZE_LIMIT은 내일 다시 하거나 다른 파일로 바꾸라고 하고 버튼을 거둔다', () => {
    expect(fail(429, 'RATE_LIMITED', { reason: 'REANALYZE_LIMIT' })).toEqual({
      kind: 'message',
      message: REANALYZE_LIMIT_MESSAGE,
      final: true,
    });
    expect(REANALYZE_LIMIT_MESSAGE).toContain('내일 다시');
    expect(REANALYZE_LIMIT_MESSAGE).toContain('다른 파일로 바꿔주세요');
  });

  it('잠깐 호출 한도(429 RATE_LIMIT)는 잠시 뒤 다시 누를 수 있다', () => {
    expect(fail(429, 'RATE_LIMITED', { reason: 'RATE_LIMIT' })).toEqual({
      kind: 'message',
      message: RATE_LIMITED_MESSAGE,
      final: false,
    });
  });

  it('410 FILE_DELETED는 파일이 지워졌다고 알리고 버튼을 거둔다', () => {
    expect(fail(410, 'FILE_DELETED')).toEqual({
      kind: 'message',
      message: DELETED_MESSAGE,
      final: true,
    });
    expect(DELETED_MESSAGE).toContain('삭제된 파일');
  });

  it('사양서 · 남의 파일(404 · 403)은 다시 할 수 없는 파일로 안내한다', () => {
    expect(fail(404, 'NOT_FOUND')).toMatchObject({ final: true });
    expect(fail(403, 'FORBIDDEN')).toMatchObject({ final: true });
  });

  it('연결 · 서버 오류는 다시 누를 수 있다', () => {
    expect(fail(0, NETWORK_ERROR)).toMatchObject({ final: false });
    expect(fail(503, 'SERVICE_UNAVAILABLE')).toMatchObject({
      message: '다시 분석하지 못했어요. 잠시 후 다시 시도해주세요.',
      final: false,
    });
    expect(reanalyzeFailure(new Error('boom'))).toMatchObject({
      final: false,
    });
  });
});

describe('analysisNoticeText', () => {
  const failed = {
    ...previewAnalysis,
    status: 'FAILED' as const,
    failureReason: 'WORKER_ERROR' as const,
    computable: false,
    notice: {
      code: 'ANALYSIS_FAILED' as const,
      message:
        '분석하지 못했어요. 다시 분석하거나(하루 3번), 그대로 검토를 요청할 수 있어요',
    },
  };

  it('다시 분석할 수 있으면 서버 문구를 그대로 쓴다', () => {
    expect(analysisNoticeText({ ...failed, canRetry: true })).toBe(
      failed.notice.message,
    );
  });

  it('하루 3번을 다 써 다시 분석할 수 없으면 한도 안내로 바꾼다', () => {
    expect(analysisNoticeText({ ...failed, canRetry: false })).toBe(
      REANALYZE_LIMIT_MESSAGE,
    );
  });

  it('다른 안내(오래 걸림 · 수리 실패)와 안내가 없는 상태는 그대로 둔다', () => {
    const slow = {
      code: 'SLOW' as const,
      message: '평소보다 오래 걸리고 있어요',
    };
    expect(analysisNoticeText({ ...previewAnalysis, notice: slow })).toBe(
      slow.message,
    );
    expect(analysisNoticeText(previewAnalysis)).toBeNull();
    expect(analysisNoticeText(undefined)).toBeNull();
  });
});
