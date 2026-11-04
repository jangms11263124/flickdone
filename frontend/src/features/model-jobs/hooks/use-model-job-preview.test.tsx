// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';
import {
  PREVIEW_REFRESH_MARGIN_MS,
  useModelJobPreview,
} from './use-model-job-preview';

const PREVIEW = 'GET /api/v1/model-jobs/mjb_1/preview-url';

const urls = (n: number, expiresAt: string) => ({
  previewGlbUrl: `https://storage.example/preview-${n}.glb`,
  bakedGlbUrl: `https://storage.example/baked-${n}.glb`,
  conceptImageUrl: `https://storage.example/concept-${n}.png`,
  expiresAt,
});

beforeEach(() => setAccessToken('token'));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useModelJobPreview', () => {
  it('주소를 받고, 닫히기 전에 다시 받는다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let n = 0;
    const calls = fakeBackend({
      [PREVIEW]: () => {
        n += 1;
        return json(
          200,
          urls(n, new Date(Date.now() + 5 * 60_000).toISOString()),
        );
      },
    });
    const { result } = renderHook(() => useModelJobPreview('mjb_1'));

    await waitFor(() =>
      expect(result.current.urls?.previewGlbUrl).toBe(
        'https://storage.example/preview-1.glb',
      ),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000 - PREVIEW_REFRESH_MARGIN_MS);
    });
    await waitFor(() => expect(countCalls(calls, PREVIEW)).toBe(2));
    await waitFor(() =>
      expect(result.current.urls?.previewGlbUrl).toBe(
        'https://storage.example/preview-2.glb',
      ),
    );
  });

  it('다시 받다 실패해도 가진 주소는 남기고, reload로 다시 받는다', async () => {
    let fail = false;
    fakeBackend({
      [PREVIEW]: () =>
        fail
          ? apiError(503, 'SERVICE_UNAVAILABLE')
          : json(200, urls(1, '2099-01-01T00:00:00.000Z')),
    });
    const { result } = renderHook(() => useModelJobPreview('mjb_1'));
    await waitFor(() => expect(result.current.urls).not.toBeNull());

    fail = true;
    act(() => result.current.reload());

    await waitFor(() =>
      expect(result.current.error).toBe(
        '미리보기를 불러오지 못했어요. 다시 시도해주세요.',
      ),
    );
    expect(result.current.urls?.previewGlbUrl).toBe(
      'https://storage.example/preview-1.glb',
    );
  });

  it('만료가 아주 멀어도 곧바로 다시 부르지 않는다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls = fakeBackend({
      [PREVIEW]: () => json(200, urls(1, '2099-01-01T00:00:00.000Z')),
    });
    renderHook(() => useModelJobPreview('mjb_1'));
    await waitFor(() => expect(countCalls(calls, PREVIEW)).toBe(1));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(countCalls(calls, PREVIEW)).toBe(1);
  });

  it('작업이 없으면 부르지 않는다', () => {
    const calls = fakeBackend({});
    const { result } = renderHook(() => useModelJobPreview(null));
    expect(result.current.urls).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
