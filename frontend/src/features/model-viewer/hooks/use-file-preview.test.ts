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

it('주소를 미리 바꾸는 동안 모델 key와 주소를 그대로 두어 뷰어가 다시 열리지 않는다', async () => {
  fakeBackend({
    [META]: () => json(200, previewFile),
    [URL_REQUEST]: () =>
      json(200, {
        ...previewDownload(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
  });
  const view = renderHook(() => useFilePreview('fil_1', 'part.obj', 'done'));
  await tick();
  const first = view.result.current.model;
  // 재발급 요청이 나간 직후(응답 전)에도 뷰어에 넘기는 모델이 그대로다
  act(() => {
    vi.advanceTimersByTime(30_000);
  });
  expect(view.result.current.model).toEqual(first);
  await tick();
  expect(view.result.current.model.key).toBe(first.key);
  expect(view.result.current.model.url).not.toBeNull();
});

it('창으로 돌아와도 주소가 살아 있으면 다시 받지 않고, 만료가 가까우면 모델을 둔 채 새 주소만 받는다', async () => {
  const calls = fakeBackend({
    [META]: () => json(200, previewFile),
    [URL_REQUEST]: () => json(200, previewDownload()),
  });
  const view = renderHook(() => useFilePreview('fil_1', 'part.obj', 'done'));
  await tick();
  const first = view.result.current.model;
  act(() => {
    globalThis.dispatchEvent(new Event('focus'));
  });
  await tick();
  expect(countCalls(calls, URL_REQUEST)).toBe(1);
  expect(view.result.current.model).toEqual(first);

  // 백그라운드 탭에서 타이머가 늦어져 주소가 거의 만료된 채 돌아온 경우
  vi.setSystemTime(Date.now() + 290_000);
  act(() => {
    globalThis.dispatchEvent(new Event('focus'));
  });
  expect(view.result.current.model.url).not.toBeNull();
  expect(view.result.current.model.key).toBe(first.key);
  await tick();
  expect(countCalls(calls, URL_REQUEST)).toBe(2);
  expect(view.result.current.model.key).toBe(first.key);
});

it('불러오지 못한 미리보기는 창으로 돌아오면 다시 받는다', async () => {
  let fail = true;
  const calls = fakeBackend({
    [META]: () => json(200, previewFile),
    [URL_REQUEST]: () =>
      fail ? apiError(500, 'INTERNAL') : json(200, previewDownload()),
  });
  const view = renderHook(() => useFilePreview('fil_1', 'part.obj', 'done'));
  await tick();
  expect(view.result.current.problem).toBe('unavailable');
  fail = false;
  act(() => {
    globalThis.dispatchEvent(new Event('focus'));
  });
  await tick();
  expect(countCalls(calls, URL_REQUEST)).toBe(2);
  expect(view.result.current.model.url).not.toBeNull();
});

it('PREVIEW_UNAVAILABLE은 일반 실패와 따로 알리고, 창으로 돌아와도 · 기다려도 다시 받지 않다가 분석이 바뀌면 새로 받는다', async () => {
  let missing = true;
  const calls = fakeBackend({
    [META]: () => json(200, previewFile),
    [URL_REQUEST]: () =>
      missing
        ? apiError(409, 'PREVIEW_UNAVAILABLE')
        : json(200, previewDownload('PREVIEW')),
  });
  const view = renderHook(
    ({ revision }) => useFilePreview('fil_1', 'part.obj', revision),
    { initialProps: { revision: 'done' } },
  );
  await tick();
  expect(view.result.current.problem).toBe('noPreview');
  expect(view.result.current.model.url).toBeNull();
  act(() => {
    globalThis.dispatchEvent(new Event('focus'));
  });
  await tick(60_000);
  expect(countCalls(calls, URL_REQUEST)).toBe(1);
  // 운영자가 다시 분석해 미리보기가 생기면 분석 결과(revision)가 바뀌어 새로 받는다
  missing = false;
  view.rerender({ revision: 'reanalyzed' });
  await tick();
  expect(countCalls(calls, URL_REQUEST)).toBe(2);
  expect(view.result.current.problem).toBeNull();
  expect(view.result.current.model.url).not.toBeNull();
});

it('주소를 미리 바꾸다 잠깐 실패해도 그려 둔 모델을 안내로 덮지 않는다', async () => {
  let fail = false;
  fakeBackend({
    [META]: () => json(200, previewFile),
    [URL_REQUEST]: () =>
      fail
        ? apiError(500, 'INTERNAL')
        : json(200, {
            ...previewDownload(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          }),
  });
  const view = renderHook(() => useFilePreview('fil_1', 'part.obj', 'done'));
  await tick();
  const first = view.result.current.model;
  fail = true;
  await tick(30_000);
  expect(view.result.current.problem).toBeNull();
  expect(view.result.current.model).toEqual(first);
});

it('주소를 미리 바꾸다 FILE_NOT_READY를 받으면 모델을 둔 채 갱신으로 다시 확인한다', async () => {
  let urlCount = 0;
  const calls = fakeBackend({
    [META]: () => json(200, previewFile),
    [URL_REQUEST]: () =>
      ++urlCount === 2
        ? apiError(409, 'FILE_NOT_READY')
        : json(200, {
            ...previewDownload(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          }),
  });
  const view = renderHook(() => useFilePreview('fil_1', 'part.obj', 'done'));
  await tick();
  const first = view.result.current.model;
  await tick(30_000);
  expect(countCalls(calls, URL_REQUEST)).toBe(2);
  expect(view.result.current.problem).toBeNull();
  expect(view.result.current.model).toEqual(first);
  act(() => {
    vi.advanceTimersByTime(3000);
  });
  expect(view.result.current.model).toEqual(first);
  await tick();
  expect(countCalls(calls, URL_REQUEST)).toBe(3);
  expect(view.result.current.model.key).toBe(first.key);
});

it('주소를 바꾸며 원본 대신 서버 미리보기를 받으면 모델 key와 형식을 바꿔 새로 연다', async () => {
  let urlCount = 0;
  fakeBackend({
    [META]: () => json(200, previewFile),
    [URL_REQUEST]: () =>
      json(200, {
        ...previewDownload(++urlCount === 1 ? 'ORIGINAL' : 'PREVIEW'),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
  });
  const view = renderHook(() => useFilePreview('fil_1', 'part.obj', 'done'));
  await tick();
  const original = view.result.current.model;
  expect(original.format).toBe('obj');
  await tick(30_000);
  expect(view.result.current.model.format).toBe('stl');
  expect(view.result.current.model.key).not.toBe(original.key);
  expect(view.result.current.model.url).not.toBeNull();
});
