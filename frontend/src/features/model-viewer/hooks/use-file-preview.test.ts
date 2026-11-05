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
import { previewDownload, previewFile } from '../utils/test-preview';
import { useFilePreview } from './use-file-preview';

const META = 'GET /api/v1/files/fil_1';
const URL_REQUEST = 'GET /api/v1/files/fil_1/download-url';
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

it('만료 30초 전에 URL을 재발급하고 제거 후에는 타이머가 요청하지 않는다', async () => {
  const calls = fakeBackend({
    [META]: () => json(200, previewFile),
    [URL_REQUEST]: () =>
      json(200, {
        ...previewDownload(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
  });
  const view = renderHook(() => useFilePreview('fil_1', 'part.obj', 'done'));
  await tick();
  expect(view.result.current.model.url).not.toBeNull();
  await tick(29_999);
  expect(countCalls(calls, URL_REQUEST)).toBe(1);
  await tick(1);
  expect(countCalls(calls, URL_REQUEST)).toBe(2);
  view.unmount();
  await tick(90_000);
  expect(countCalls(calls, URL_REQUEST)).toBe(2);
});

it('업로드 중과 FILE_NOT_READY는 3초마다 확인하고 준비되면 멈춘다', async () => {
  let metaCount = 0;
  let urlCount = 0;
  const calls = fakeBackend({
    [META]: () =>
      json(200, {
        ...previewFile,
        status: ++metaCount === 1 ? 'UPLOADING' : 'UPLOADED',
      }),
    [URL_REQUEST]: () =>
      ++urlCount === 1
        ? apiError(409, 'FILE_NOT_READY')
        : json(200, previewDownload()),
  });
  const view = renderHook(() => useFilePreview('fil_1', 'part.obj', 'pending'));
  await tick();
  expect(view.result.current.problem).toBe('waiting');
  expect(countCalls(calls, URL_REQUEST)).toBe(0);
  await tick(3000);
  expect(view.result.current.problem).toBe('waiting');
  await tick(3000);
  expect(view.result.current.model.url).not.toBeNull();
  expect(countCalls(calls, URL_REQUEST)).toBe(2);
});

it('과거 파일의 늦은 응답은 현재 모델을 덮거나 서명 URL 요청을 이어가지 않는다', async () => {
  let resolveOld!: (value: Response) => void;
  const old = new Promise<Response>((resolve) => {
    resolveOld = resolve;
  });
  const calls = fakeBackend({
    [META]: () => old,
    'GET /api/v1/files/fil_2': () =>
      json(200, { ...previewFile, fileId: 'fil_2' }),
    'GET /api/v1/files/fil_2/download-url': () => json(200, previewDownload()),
  });
  const view = renderHook(({ id }) => useFilePreview(id, id, 'done'), {
    initialProps: { id: 'fil_1' },
  });
  await tick();
  view.rerender({ id: 'fil_2' });
  await tick();
  const current = view.result.current.model;
  await act(async () => {
    resolveOld(json(200, previewFile));
  });
  await tick();
  expect(view.result.current.model).toEqual(current);
  expect(countCalls(calls, URL_REQUEST)).toBe(0);
});

it('잘못된 만료 시각이나 이미 만료된 주소는 모델에 전달하거나 자동 반복하지 않는다', async () => {
  const calls = fakeBackend({
    [META]: () => json(200, previewFile),
    [URL_REQUEST]: () =>
      json(200, {
        ...previewDownload(),
        expiresAt: new Date(Date.now() - 1).toISOString(),
      }),
  });
  const view = renderHook(() => useFilePreview('fil_1', 'part.obj', 'done'));
  await tick();
  expect(view.result.current.problem).toBe('unavailable');
  expect(view.result.current.model.url).toBeNull();
  await tick(60_000);
  expect(countCalls(calls, URL_REQUEST)).toBe(1);
});
