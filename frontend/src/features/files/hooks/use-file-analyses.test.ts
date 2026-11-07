// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';
import type { FileAnalysis } from '../api/files-api';
import { previewAnalysis } from '@/features/model-viewer/utils/test-preview';
import { useFileAnalyses } from './use-file-analyses';

const QUERY = 'GET /api/v1/files/fil_1/analysis';
const tick = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
beforeEach(() => {
  vi.useFakeTimers();
  setAccessToken(null);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('3초마다 분석을 조회하고 계산 불가로 끝나도 bboxMm를 유지하며 폴링을 멈춘다', async () => {
  let queries = 0;
  const calls = fakeBackend({
    [QUERY]: () =>
      json(
        200,
        ++queries < 3
          ? {
              ...previewAnalysis,
              status: queries === 1 ? 'QUEUED' : 'RUNNING',
              bboxMm: null,
            }
          : { ...previewAnalysis, computable: false },
      ),
  });
  const view = renderHook(() => useFileAnalyses(['fil_1'], 'guest'));
  await tick();
  expect(view.result.current.analyses.fil_1.status).toBe('QUEUED');
  await tick(3000);
  expect(view.result.current.analyses.fil_1.status).toBe('RUNNING');
  await tick(3000);
  expect(view.result.current.analyses.fil_1.bboxMm).toEqual(
    previewAnalysis.bboxMm,
  );
  expect(view.result.current.analyses.fil_1.computable).toBe(false);
  await tick(9000);
  expect(countCalls(calls, QUERY)).toBe(3);
});

it.each([403, 404, 410])(
  '%i 권한·삭제 응답은 세 번 반복하지 않고 중단한다',
  async (status) => {
    const calls = fakeBackend({ [QUERY]: () => apiError(status, 'NOT_FOUND') });
    const view = renderHook(() => useFileAnalyses(['fil_1'], 'guest'));
    await tick();
    expect(view.result.current.inaccessible.has('fil_1')).toBe(true);
    expect(view.result.current.unavailable.has('fil_1')).toBe(true);
    await tick(12_000);
    expect(countCalls(calls, QUERY)).toBe(1);
  },
);

it('서버 장애는 세 번까지 확인하고 실패 상태로 종료한다', async () => {
  const calls = fakeBackend({
    [QUERY]: () => apiError(503, 'STORAGE_UNAVAILABLE'),
  });
  const view = renderHook(() => useFileAnalyses(['fil_1'], 'guest'));
  await tick();
  await tick(6000);
  expect(view.result.current.unavailable.has('fil_1')).toBe(true);
  expect(view.result.current.inaccessible.has('fil_1')).toBe(false);
  await tick(6000);
  expect(countCalls(calls, QUERY)).toBe(3);
});

it('로그인·소유자 변경 즉시 이전 치수를 숨기고 새로운 권한으로 재조회한다', async () => {
  let denied = false;
  fakeBackend({
    [QUERY]: () =>
      denied ? apiError(404, 'NOT_FOUND') : json(200, previewAnalysis),
  });
  const view = renderHook(({ scope }) => useFileAnalyses(['fil_1'], scope), {
    initialProps: { scope: 'guest' },
  });
  await tick();
  expect(view.result.current.analyses.fil_1.bboxMm).toBeTruthy();
  denied = true;
  view.rerender({ scope: 'member:other' });
  expect(view.result.current.analyses.fil_1).toBeUndefined();
  await tick();
  expect(view.result.current.inaccessible.has('fil_1')).toBe(true);
});

it('인증 복원 중에는 요청하지 않고 파일이 바뀌면 과거 측정값을 노출하지 않는다', async () => {
  const calls = fakeBackend({ [QUERY]: () => json(200, previewAnalysis) });
  const view = renderHook(
    ({ ids, enabled }) => useFileAnalyses(ids, 'guest', enabled),
    { initialProps: { ids: ['fil_1'], enabled: false } },
  );
  await tick();
  expect(calls).toHaveLength(0);
  view.rerender({ ids: ['fil_1'], enabled: true });
  await tick();
  expect(view.result.current.analyses.fil_1).toBeTruthy();
  view.rerender({ ids: ['fil_2'], enabled: true });
  expect(view.result.current.analyses.fil_1).toBeUndefined();
});

it('refresh는 3초를 기다리지 않고 끝나지 않은 분석을 바로 다시 조회하고, 조회 중이면 끝난 뒤 한 번만 더 조회한다', async () => {
  let status: FileAnalysis['status'] = 'QUEUED';
  let answer: (() => void) | null = null;
  let hold = false;
  const calls = fakeBackend({
    // 조회를 받은 때의 상태로 답한다
    [QUERY]: async () => {
      const now = status;
      if (hold) await new Promise<void>((resolve) => (answer = resolve));
      return json(200, { ...previewAnalysis, status: now });
    },
  });
  const view = renderHook(() => useFileAnalyses(['fil_1'], 'guest'));
  await tick();
  expect(countCalls(calls, QUERY)).toBe(1);

  // 조회가 오래 걸리는 동안 신호가 여러 번 온다
  hold = true;
  act(() => view.result.current.refresh());
  await tick();
  expect(countCalls(calls, QUERY)).toBe(2);
  act(() => {
    view.result.current.refresh();
    view.result.current.refresh();
  });
  await tick();
  expect(countCalls(calls, QUERY)).toBe(2);

  // 붙잡힌 조회는 대기 중으로 답하고, 그사이 끝난 결과를 모아 둔 한 번으로 바로 받는다
  hold = false;
  status = 'SUCCEEDED';
  act(() => answer?.());
  await tick();
  expect(countCalls(calls, QUERY)).toBe(3);
  expect(view.result.current.analyses.fil_1.status).toBe('SUCCEEDED');

  // 끝난 분석은 신호를 받아도 다시 조회하지 않는다
  act(() => view.result.current.refresh());
  await tick(9000);
  expect(countCalls(calls, QUERY)).toBe(3);
});
