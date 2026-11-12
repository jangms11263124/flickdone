// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fetchFileAnalysis,
  type FileAnalysis,
} from '@/features/files/api/files-api';
import { ApiError } from '@/lib/api/api-error';
import { ReviewItemCard } from './review-item-card';
import { pricedItem } from './review-queue.fixtures';

vi.mock('@/features/files/api/files-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/files/api/files-api')>()),
  fetchFileAnalysis: vi.fn(),
}));

const result: FileAnalysis = {
  status: 'SUCCEEDED',
  attempts: 1,
  failureReason: null,
  measuredTarget: 'ORIGINAL',
  repairStatus: 'NOT_NEEDED',
  bboxMm: { x: 10, y: 20, z: 30 },
  volumeMm3: 6000,
  surfaceAreaMm2: null,
  overhangRatio: null,
  isWatertight: true,
  isManifold: true,
  hasSelfIntersection: false,
  computable: true,
  notice: null,
  canRetry: false,
};

const fetchAnalysis = vi.mocked(fetchFileAnalysis);
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const button = () => screen.getByRole('button', { name: '다시 분석' });

beforeEach(() => {
  vi.useFakeTimers();
  fetchAnalysis.mockReset().mockResolvedValue(result);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('검토 품목 재분석', () => {
  it('요청을 한 번만 보내고 재분석 실패 후에도 기존 유효 측정값을 보여준다', async () => {
    const reanalyze = vi
      .fn()
      .mockResolvedValue({ ...result, status: 'QUEUED' });
    const refresh = vi.fn();
    render(
      <ReviewItemCard
        item={pricedItem()}
        reanalyze={reanalyze}
        refresh={refresh}
      />,
    );
    await tick(0);
    expect(screen.getByText('10.0 × 20.0 × 30.0')).toBeTruthy();

    act(() => {
      fireEvent.click(button());
      fireEvent.click(button());
    });
    await tick(0);
    expect(reanalyze).toHaveBeenCalledTimes(1);
    expect(screen.getByText('분석 대기')).toBeTruthy();
    expect(button()).toHaveProperty('disabled', true);

    fetchAnalysis.mockResolvedValueOnce({ ...result, status: 'RUNNING' });
    await tick(3000);
    expect(screen.getByText('분석 중')).toBeTruthy();
    fetchAnalysis.mockResolvedValueOnce({
      ...result,
      status: 'FAILED',
      failureReason: 'WORKER_ERROR',
    });
    await tick(3000);
    expect(screen.getByText('분석 실패')).toBeTruthy();
    expect(screen.getByText('기존 유효 측정값')).toBeTruthy();
    expect(screen.getByText('10.0 × 20.0 × 30.0')).toBeTruthy();
    expect(refresh).toHaveBeenCalledTimes(2);
    await tick(3000);
    expect(fetchAnalysis).toHaveBeenCalledTimes(3);
  });

  it('다른 운영자가 재분석 중이면 다시 요청하지 않고 성공 결과를 갱신한다', async () => {
    const reanalyze = vi
      .fn()
      .mockRejectedValue(new ApiError(409, 'ANALYSIS_IN_PROGRESS', ''));
    const refresh = vi.fn();
    const item = pricedItem();
    render(
      <ReviewItemCard
        item={{ ...item, file: { ...item.file, unit: 'INCH' } }}
        reanalyze={reanalyze}
        refresh={refresh}
      />,
    );
    await tick(0);
    fetchAnalysis.mockResolvedValueOnce({ ...result, status: 'RUNNING' });
    fireEvent.click(button());
    await act(async () => {});
    await tick(0);
    expect(screen.getByText('분석 중')).toBeTruthy();
    expect(button()).toHaveProperty('disabled', true);

    fetchAnalysis.mockResolvedValueOnce({
      ...result,
      bboxMm: { x: 25.4, y: 20, z: 30 },
    });
    await tick(3000);
    expect(screen.getByText('25.4 × 20.0 × 30.0')).toBeTruthy();
    expect(
      screen.getByText(/mm 출력용 파일이 준비됐는지는 조정할 때/),
    ).toBeTruthy();
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(reanalyze).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      409,
      'ANALYSIS_NOT_RETRYABLE',
      '업로드가 끝난 원본 파일만 다시 분석할 수 있어요.',
    ],
    [410, 'FILE_DELETED', '원본 파일이 삭제되어 다시 분석할 수 없어요.'],
    [403, 'FORBIDDEN', '이 파일의 분석을 확인하거나 요청할 권한이 없어요.'],
  ])(
    '요청이 거절되면 안내하고 버튼을 잠근다 (%s %s)',
    async (status, code, message) => {
      const reanalyze = vi
        .fn()
        .mockRejectedValue(new ApiError(status, code, ''));
      render(
        <ReviewItemCard
          item={pricedItem()}
          reanalyze={reanalyze}
          refresh={vi.fn()}
        />,
      );
      await tick(0);
      fireEvent.click(button());
      await tick(0);
      expect(screen.getByRole('alert').textContent).toBe(message);
      expect(button()).toHaveProperty('disabled', true);
    },
  );

  it('품목을 떠나면 분석 상태 요청을 취소한다', async () => {
    fetchAnalysis.mockImplementationOnce(() => new Promise(() => {}));
    const view = render(
      <ReviewItemCard
        item={pricedItem()}
        reanalyze={vi.fn()}
        refresh={vi.fn()}
      />,
    );
    await tick(0);
    const signal = fetchAnalysis.mock.calls[0][1];
    view.unmount();
    expect(signal?.aborted).toBe(true);
  });
});
