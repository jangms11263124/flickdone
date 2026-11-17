// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ViewerModel } from '../types';
import { clearCachedModels, useModelGeometry } from './use-model-geometry';

// 실제 파서로 읽는다: 기억한 파일 내용이 한 번 읽은 뒤에도 그대로 다시 읽히는지 본다
const STL = [
  'solid a',
  'facet normal 0 0 1',
  'outer loop',
  'vertex 0 0 0',
  'vertex 1 0 0',
  'vertex 0 1 0',
  'endloop',
  'endfacet',
  'endsolid a',
].join('\n');

const model: ViewerModel = {
  key: 'exhibit:1:0',
  url: 'https://storage.test/exhibits/a.stl?sig=1',
  format: 'stl',
  label: '촉각 모델',
  cacheKey: 'exhibit:1:/exhibits/a.stl',
};

beforeEach(() => {
  clearCachedModels();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      arrayBuffer: async () => new TextEncoder().encode(STL).buffer,
    })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('모델 파일 기억 (5차 QA 미술관)', () => {
  it('실제 파서로 읽은 파일을 기억해, 새 서명 주소로 다시 열어도 받지 않고 같은 모양을 읽는다', async () => {
    const first = renderHook(() => useModelGeometry(model));
    await waitFor(() => expect(first.result.current.preview).not.toBeNull());
    const count =
      first.result.current.preview?.geometry.getAttribute('position').count;
    first.unmount();

    const second = renderHook(() =>
      useModelGeometry({
        ...model,
        url: 'https://storage.test/exhibits/a.stl?sig=2',
      }),
    );
    await waitFor(() => expect(second.result.current.preview).not.toBeNull());
    expect(
      second.result.current.preview?.geometry.getAttribute('position').count,
    ).toBe(count);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
