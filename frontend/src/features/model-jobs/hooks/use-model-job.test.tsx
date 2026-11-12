// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RECONNECT_MS, SILENCE_MS, setAccessToken } from '@/lib/api';
import { apiError, countCalls, json } from '@/lib/api/test-backend';
import type { ModelJob } from '../api/model-jobs-api';
import { modelJob } from '../utils/test-model-job';
import { sseBackend } from '@/lib/api/test-sse';
import { useModelJob } from './use-model-job';

const EVENTS = 'GET /api/v1/model-jobs/mjb_1/events';
const GET = 'GET /api/v1/model-jobs/mjb_1';
const CANCEL = 'POST /api/v1/model-jobs/mjb_1/cancel';

/** 조회할 때마다 차례로 답한다. 마지막 응답은 계속 쓴다 */
function sequence(...jobs: ModelJob[]) {
  let index = 0;
  return () => json(200, jobs[Math.min(index++, jobs.length - 1)]);
}

beforeEach(() => setAccessToken('token'));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useModelJob', () => {
  it('변경 신호를 먼저 열고, 열리면 조회한다. MODEL_JOB_UPDATED면 다시 조회하고 끝나면 닫는다', async () => {
    const server = sseBackend({
      [GET]: sequence(
        modelJob({ status: 'GPU_RUNNING', stage: 'BUILDING_3D' }),
        modelJob({
          status: 'SUCCEEDED',
          updatedAt: '2026-11-03T05:17:00.000Z',
        }),
      ),
    });
    const { result } = renderHook(() => useModelJob('mjb_1'));

    await waitFor(() => expect(result.current.job?.status).toBe('GPU_RUNNING'));
    const order = server.calls.map((c) => `${c.method} ${c.path}`);
    expect(order.indexOf(EVENTS)).toBeLessThan(order.indexOf(GET));
    expect(
      server.calls
        .find((c) => c.path.endsWith('/events'))
        ?.headers.get('Authorization'),
    ).toBe('Bearer token');

    act(() => server.push('PING'));
    expect(countCalls(server.calls, GET)).toBe(1);
    act(() => server.push('MODEL_JOB_UPDATED'));

    await waitFor(() => expect(result.current.job?.status).toBe('SUCCEEDED'));
    expect(countCalls(server.calls, GET)).toBe(2);
    await waitFor(() => expect(server.open()).toBe(0));
    expect(countCalls(server.calls, EVENTS)).toBe(1);
  });

  it('60초 동안 아무 이벤트가 없으면 닫고 다시 열어 조회한다', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const server = sseBackend({
      [GET]: () => json(200, modelJob({ status: 'GPU_RUNNING' })),
    });
    renderHook(() => useModelJob('mjb_1'));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(countCalls(server.calls, EVENTS)).toBe(1);
    expect(countCalls(server.calls, GET)).toBe(1);

    await act(() => vi.advanceTimersByTimeAsync(SILENCE_MS - 1));
    expect(countCalls(server.calls, EVENTS)).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    // 끊긴 연결이 AbortError로 끝나고 다시 열 때까지 기다린다
    for (let i = 0; i < 5; i += 1) {
      await act(() => vi.advanceTimersByTimeAsync(10));
    }

    expect(countCalls(server.calls, EVENTS)).toBe(2);
    expect(countCalls(server.calls, GET)).toBe(2);
    expect(server.open()).toBe(1);
  });

  it('서버가 연결을 닫으면 곧 다시 열고, 열릴 때마다 다시 조회한다', async () => {
    const server = sseBackend({
      [GET]: () => json(200, modelJob({ status: 'GPU_RUNNING' })),
    });
    renderHook(() => useModelJob('mjb_1'));
    await waitFor(() => expect(countCalls(server.calls, GET)).toBe(1));

    act(() => server.close());

    await waitFor(() => expect(countCalls(server.calls, EVENTS)).toBe(2), {
      timeout: 2000,
    });
    await waitFor(() => expect(countCalls(server.calls, GET)).toBe(2));
  });

  it('없는 작업(404)이면 오류를 보이고 다시 열지 않는다. retry로 처음부터 다시 연다', async () => {
    const server = sseBackend({ [GET]: () => apiError(404, 'NOT_FOUND') });
    const { result } = renderHook(() => useModelJob('mjb_1'));

    await waitFor(() =>
      expect(result.current.error).toBe('만들던 모양을 찾지 못했어요.'),
    );
    expect(server.open()).toBe(0);

    act(() => result.current.retry());

    expect(result.current.error).toBeNull();
    await waitFor(() => expect(countCalls(server.calls, EVENTS)).toBe(2));
  });

  it('그만 만들기: 취소 결과를 바로 쓰고 연결을 닫는다. 늦게 온 조회 응답이 덮지 않는다', async () => {
    const running = modelJob({ status: 'GPU_RUNNING' });
    const server = sseBackend({
      [GET]: () => json(200, running),
      [CANCEL]: () =>
        json(
          200,
          modelJob({
            status: 'CANCELED',
            updatedAt: '2026-11-03T05:15:00.000Z',
          }),
        ),
    });
    const { result } = renderHook(() => useModelJob('mjb_1'));
    await waitFor(() => expect(result.current.job?.status).toBe('GPU_RUNNING'));

    let canceled = false;
    await act(async () => {
      canceled = await result.current.cancel();
    });

    expect(canceled).toBe(true);
    expect(result.current.job?.status).toBe('CANCELED');
    await waitFor(() => expect(server.open()).toBe(0));
  });

  it('이미 끝난 작업을 그만두면(409) 오류 대신 지금 상태를 다시 받는다', async () => {
    let finished = false;
    const server = sseBackend({
      [GET]: () =>
        json(
          200,
          finished
            ? modelJob({
                status: 'SUCCEEDED',
                updatedAt: '2026-11-03T05:17:00.000Z',
              })
            : modelJob({ status: 'CPU_RUNNING' }),
        ),
      [CANCEL]: () => {
        finished = true;
        return apiError(409, 'MODEL_JOB_FINISHED');
      },
    });
    const { result } = renderHook(() => useModelJob('mjb_1'));
    await waitFor(() => expect(result.current.job?.status).toBe('CPU_RUNNING'));

    await act(async () => {
      await result.current.cancel();
    });

    expect(result.current.cancelError).toBeNull();
    expect(result.current.job?.status).toBe('SUCCEEDED');
    expect(countCalls(server.calls, CANCEL)).toBe(1);
  });

  it('그만두지 못하면 문구를 보이고 작업은 그대로', async () => {
    sseBackend({
      [GET]: () => json(200, modelJob({ status: 'GPU_RUNNING' })),
      [CANCEL]: () => apiError(500, 'INTERNAL_ERROR'),
    });
    const { result } = renderHook(() => useModelJob('mjb_1'));
    await waitFor(() => expect(result.current.job?.status).toBe('GPU_RUNNING'));

    await act(async () => {
      await result.current.cancel();
    });

    expect(result.current.cancelError).toBe(
      '그만두지 못했어요. 다시 시도해주세요.',
    );
    expect(result.current.job?.status).toBe('GPU_RUNNING');
  });

  it('이미 끝난 작업을 받으면 연결하지 않고, 작업이 바뀌면 처음부터 따라간다', async () => {
    const server = sseBackend({
      'GET /api/v1/model-jobs/mjb_2': () =>
        json(200, modelJob({ jobId: 'mjb_2', status: 'WAITING_GPU' })),
    });
    const failed = modelJob({ status: 'FAILED' });
    const { result, rerender } = renderHook(
      ({ id, initial }) => useModelJob(id, initial),
      { initialProps: { id: 'mjb_1', initial: failed } },
    );

    expect(result.current.job?.status).toBe('FAILED');
    expect(server.calls).toHaveLength(0);

    rerender({ id: 'mjb_2', initial: failed });

    expect(result.current.job).toBeNull();
    await waitFor(() => expect(result.current.job?.jobId).toBe('mjb_2'));
  });

  it('조회가 실패하면 신호를 기다리지 않고 조회만 다시 하고, 연달아 실패하면 오류를 보인다', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let fails = 3;
    const server = sseBackend({
      [GET]: () =>
        fails-- > 0
          ? apiError(502, 'BAD_GATEWAY')
          : json(200, modelJob({ status: 'SUCCEEDED' })),
    });
    const { result } = renderHook(() => useModelJob('mjb_1'));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(countCalls(server.calls, GET)).toBe(1);

    await act(() => vi.advanceTimersByTimeAsync(RECONNECT_MS[0]));
    await act(() => vi.advanceTimersByTimeAsync(RECONNECT_MS[1]));
    expect(countCalls(server.calls, GET)).toBe(3);
    expect(result.current.error).toBe(
      '진행 상황을 불러오지 못했어요. 다시 시도해주세요.',
    );

    await act(() => vi.advanceTimersByTimeAsync(RECONNECT_MS[2]));
    expect(result.current.job?.status).toBe('SUCCEEDED');
    expect(result.current.error).toBeNull();
    expect(countCalls(server.calls, EVENTS)).toBe(1);
  });

  it('다른 작업으로 바뀌면 앞 작업의 그만두기 실패 문구를 지운다', async () => {
    sseBackend({
      [GET]: () => json(200, modelJob({ status: 'GPU_RUNNING' })),
      [CANCEL]: () => apiError(500, 'INTERNAL_ERROR'),
      'GET /api/v1/model-jobs/mjb_2': () =>
        json(200, modelJob({ jobId: 'mjb_2' })),
    });
    const { result, rerender } = renderHook(({ id }) => useModelJob(id), {
      initialProps: { id: 'mjb_1' },
    });
    await waitFor(() => expect(result.current.job?.status).toBe('GPU_RUNNING'));
    await act(async () => {
      await result.current.cancel();
    });
    expect(result.current.cancelError).not.toBeNull();

    rerender({ id: 'mjb_2' });

    expect(result.current.cancelError).toBeNull();
  });
});
