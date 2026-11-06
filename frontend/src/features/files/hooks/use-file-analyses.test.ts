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
