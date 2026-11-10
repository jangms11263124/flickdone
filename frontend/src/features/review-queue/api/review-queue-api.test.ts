import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/api-error';
import { reviewQueueApi } from './review-queue-api';

const request = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => ({ apiRequest: request }));

// 각 테스트가 응답을 직접 정하므로 앞 테스트의 설정을 비운다.
// 화살표 함수가 목을 그대로 돌려주면 vitest가 정리 콜백으로 한 번 더 호출하므로 반환하지 않는다.
beforeEach(() => {
  request.mockReset();
});

describe('reviewQueueApi', () => {
  it('목록은 상태·사유·페이지 조건을 쿼리로 보낸다', async () => {
    const response = { items: [], page: 2, size: 20, total: 0 };
    request.mockResolvedValue(response);
    const signal = new AbortController().signal;
    const query = {
      status: 'APPROVED',
      reason: 'HIGH_AMOUNT',
      page: 2,
      size: 20,
    } as const;
    await expect(reviewQueueApi.list(query, signal)).resolves.toBe(response);
    expect(request).toHaveBeenCalledWith('/admin/review-tasks', {
      query,
      signal,
    });
  });

  it('사유를 고르지 않으면 쿼리에 사유를 넣지 않는다', async () => {
    request.mockResolvedValue({ items: [], page: 1, size: 20, total: 0 });
    const signal = new AbortController().signal;
    await reviewQueueApi.list({ status: 'OPEN', page: 1, size: 20 }, signal);
    const options = request.mock.calls[0][1] as { query: object };
    expect(options.query).toEqual({ status: 'OPEN', page: 1, size: 20 });
    expect(options.query).not.toHaveProperty('reason');
  });

  it('상세는 검토 건 번호를 경로에 안전하게 넣는다', async () => {
    const detail = { taskId: 'a/b?c' };
    request.mockResolvedValue(detail);
    const signal = new AbortController().signal;
    await expect(reviewQueueApi.detail('a/b?c', signal)).resolves.toBe(detail);
    expect(request).toHaveBeenCalledWith('/admin/review-tasks/a%2Fb%3Fc', {
      signal,
    });
  });

  it('재분석은 운영자 경로에 모델 파일 번호를 넣어 POST한다', async () => {
    const queued = { status: 'QUEUED' };
    const signal = new AbortController().signal;
    request.mockResolvedValue(queued);
    await expect(reviewQueueApi.reanalyze?.('file/a', signal)).resolves.toBe(
      queued,
    );
    expect(request).toHaveBeenCalledWith('/admin/files/file%2Fa/reanalyze', {
      method: 'POST',
      signal,
    });
  });

  it('승인은 메모를 본문으로 POST하고 응답을 그대로 돌려준다', async () => {
    const resolution = {
      taskId: 'a/b',
      status: 'APPROVED',
      quote: { quoteNo: 'Q-1', status: 'QUOTED', expiresAt: null },
    };
    request.mockResolvedValue(resolution);
    await expect(
      reviewQueueApi.approve('a/b', { note: '단가 확인함' }),
    ).resolves.toBe(resolution);
    expect(request).toHaveBeenCalledWith('/admin/review-tasks/a%2Fb/approve', {
      method: 'POST',
      body: { note: '단가 확인함' },
    });
  });

  it('반려는 사유와 메모를 본문으로 POST한다', async () => {
    request.mockResolvedValue({ taskId: 'x', status: 'REJECTED' });
    await reviewQueueApi.reject('x', { reason: '도면 불량', note: '재요청' });
    expect(request).toHaveBeenCalledWith('/admin/review-tasks/x/reject', {
      method: 'POST',
      body: { reason: '도면 불량', note: '재요청' },
    });
  });

  it('조정은 품목 목록과 사유를 본문으로 POST하고 응답을 그대로 돌려준다', async () => {
    const resolution = {
      taskId: 'a/b',
      status: 'ADJUSTED',
      quote: { quoteNo: 'Q-1', status: 'QUOTED', expiresAt: null },
    };
    request.mockResolvedValue(resolution);
    const input = {
      items: [{ itemNo: 1, unitPrice: 12000 }],
      reason: '단가 조정',
    };
    await expect(reviewQueueApi.adjust('a/b', input)).resolves.toBe(resolution);
    expect(request).toHaveBeenCalledWith('/admin/review-tasks/a%2Fb/adjust', {
      method: 'POST',
      body: input,
    });
  });

  it('처리 API의 오류도 그대로 던져 화면이 코드를 구분하게 한다', async () => {
    const error = new ApiError(409, 'REVIEW_ALREADY_RESOLVED', '이미 처리됨');
    request.mockRejectedValue(error);
    await expect(reviewQueueApi.approve('x', {})).rejects.toBe(error);
    await expect(
      reviewQueueApi.adjust('x', { items: [], reason: '사유' }),
    ).rejects.toBe(error);
    await expect(reviewQueueApi.reject('x', { reason: '사유' })).rejects.toBe(
      error,
    );
  });

  it('API 오류는 가공하지 않고 그대로 던진다', async () => {
    const error = new ApiError(403, 'FORBIDDEN', '권한이 없습니다.');
    request.mockRejectedValue(error);
    const signal = new AbortController().signal;
    await expect(reviewQueueApi.detail('x', signal)).rejects.toBe(error);
    await expect(
      reviewQueueApi.list({ status: 'OPEN', page: 1, size: 20 }, signal),
    ).rejects.toBe(error);
  });
});
