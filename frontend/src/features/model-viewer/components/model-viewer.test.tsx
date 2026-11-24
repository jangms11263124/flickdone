// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { StrictMode } from 'react';
import { BufferGeometry } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCachedModels } from '../hooks/use-model-geometry';
import { ModelViewer } from './model-viewer';
import { ViewerGesturesProvider } from './viewer-gestures';
import type { ViewerModel } from '../types';

const { parseModel } = vi.hoisted(() => ({ parseModel: vi.fn() }));
vi.mock('../utils/parse-model', () => ({ parseModel }));
vi.mock('next/dynamic', () => ({
  default: () =>
    function Scene({
      geometry,
      viewKey,
      gestures,
      grid,
    }: {
      geometry: BufferGeometry;
      viewKey?: string;
      gestures?: string;
      grid?: { cellMm: number; longestMm: number } | null;
    }) {
      return (
        <div
          data-testid="scene"
          data-geometry={geometry.uuid}
          data-view-key={viewKey}
          data-gestures={gestures}
          data-grid={grid ? `${grid.cellMm}:${grid.longestMm}` : undefined}
        />
      );
    },
}));

const model: ViewerModel = {
  key: 'a',
  url: 'https://example.test/a.stl?private-signature=hidden',
  format: 'stl',
  label: '예시 모델',
};
const geometry = () => {
  const value = new BufferGeometry();
  vi.spyOn(value, 'dispose');
  return value;
};
const response = () => ({
  ok: true,
  arrayBuffer: async () => new ArrayBuffer(1),
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response()));
  parseModel.mockReset();
  clearCachedModels();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('조작 방식 (S15P31D110-326)', () => {
  it('고객 화면: 휴대폰 256px, 두 손가락 안내, 데스크톱은 3D 위 휠로 확대 (S15P31D110-370)', async () => {
    parseModel.mockResolvedValue({ geometry: geometry() });
    const { container } = render(<ModelViewer model={model} />);
    const scene = await screen.findByTestId('scene');

    expect(scene.dataset.gestures).toBe('page');
    expect(container.querySelector('.h-64')).not.toBeNull();
    expect(container.querySelector('.h-80')).toBeNull();
    expect(container.textContent).toContain(
      '두 손가락으로 돌리고 벌려서 확대해요',
    );
    expect(container.textContent).toContain(
      '드래그로 회전 · 스크롤로 확대 · 우클릭으로 이동',
    );
    expect(container.textContent).not.toContain('Ctrl');
  });

  it('서버 치수가 없으면 파일 크기 × 단위로 바닥 눈금을 깔고, 단위도 없으면 깔지 않는다 (S15P31D110-370)', async () => {
    parseModel.mockResolvedValue({
      geometry: geometry(),
      sourceSize: { x: 2, y: 1, z: 1 },
    });
    const view = render(<ModelViewer model={model} sourceUnitMm={25.4} />);
    const scene = await screen.findByTestId('scene');
    expect(scene.dataset.grid).toBe('10:50.8');

    view.rerender(<ModelViewer model={model} />);
    expect(screen.getByTestId('scene').dataset.grid).toBeUndefined();
  });

  it('운영자 검토(viewer)는 예전 그대로: 휴대폰 320px, 한 손가락 회전 · 휠 확대', async () => {
    parseModel.mockResolvedValue({ geometry: geometry() });
    const { container } = render(
      <ViewerGesturesProvider value="viewer">
        <ModelViewer model={model} />
      </ViewerGesturesProvider>,
    );
    const scene = await screen.findByTestId('scene');

    expect(scene.dataset.gestures).toBe('viewer');
    expect(container.querySelector('.h-80')).not.toBeNull();
    expect(container.textContent).toContain('드래그로 회전 · 스크롤로 확대');
    expect(container.textContent).toContain('한 손가락으로 회전');
  });
});

describe('뷰어 상태와 요청 수명', () => {
  it('파일 없음과 주소 대기를 구분하고 불필요한 요청을 하지 않는다', () => {
    const view = render(<ModelViewer model={null} />);
    expect(screen.getByText('미리 볼 파일을 선택해주세요.')).toBeTruthy();
    view.rerender(<ModelViewer model={{ ...model, url: null }} />);
    expect(screen.getByText('3D 모델을 불러오고 있어요.')).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('모델과 독립적으로 전달받은 mm 치수만 표시하고 제거 시 자원을 정리한다', async () => {
    const mesh = geometry();
    parseModel.mockResolvedValue({ geometry: mesh });
    const view = render(
      <ModelViewer model={model} dimensionsMm={{ x: 123.4, y: 50, z: 0.5 }} />,
    );
    expect(screen.getByText('3D 모델을 불러오고 있어요.')).toBeTruthy();
    await screen.findByTestId('scene');
    expect(screen.getByText('123.4 × 50.0 × 0.5 mm')).toBeTruthy();
    expect(document.body.textContent).not.toContain('private-signature');
    view.unmount();
    expect(mesh.dispose).toHaveBeenCalledOnce();
  });

  it('실패를 알리고 같은 주소를 수동으로 다시 불러올 수 있다', async () => {
    // fetch 모의 응답은 필요한 필드만 둔다. 단언을 빼면 TS2345
    vi.mocked(fetch).mockResolvedValueOnce({ ok: false } as Response); // NOSONAR
    parseModel.mockResolvedValue({ geometry: geometry() });
    const onLoadError = vi.fn();
    render(
      <ModelViewer
        model={model}
        onLoadError={onLoadError}
        dimensionsMm={{ x: Number.NaN, y: 3, z: 2 }}
      />,
    );
    await screen.findByRole('alert');
    expect(onLoadError).toHaveBeenCalledWith('a', 'DOWNLOAD_FAILED');
    expect(screen.getByText('치수를 아직 확인할 수 없어요.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
    await screen.findByTestId('scene');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('모델 교체 시 요청을 취소하고 뒤늦은 파싱 결과를 버린다', async () => {
    const old = deferred<{ geometry: BufferGeometry }>();
    const oldMesh = geometry();
    const nextMesh = geometry();
    parseModel
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({ geometry: nextMesh });
    const view = render(<ModelViewer model={model} />);
    await waitFor(() => expect(parseModel).toHaveBeenCalledOnce());
    const firstOptions = vi.mocked(fetch).mock.calls[0][1];
    view.rerender(
      <ModelViewer
        model={{
          ...model,
          key: 'b',
          url: 'https://example.test/b.obj',
          format: 'obj',
        }}
      />,
    );
    await screen.findByTestId('scene');
    expect(firstOptions?.signal?.aborted).toBe(true);
    await act(async () => {
      old.resolve({ geometry: oldMesh });
    });
    expect(oldMesh.dispose).toHaveBeenCalledOnce();
    expect(nextMesh.dispose).not.toHaveBeenCalled();
    view.unmount();
    expect(nextMesh.dispose).toHaveBeenCalledOnce();
  });

  it('완료된 모델을 교체하면 이전 geometry를 정리한다', async () => {
    const oldMesh = geometry();
    const nextMesh = geometry();
    parseModel
      .mockResolvedValueOnce({ geometry: oldMesh })
      .mockResolvedValueOnce({ geometry: nextMesh });
    const view = render(<ModelViewer model={model} />);
    await screen.findByTestId('scene');
    view.rerender(<ModelViewer model={{ ...model, key: 'new-version' }} />);
    await screen.findByTestId('scene');
    expect(oldMesh.dispose).toHaveBeenCalledOnce();
    expect(nextMesh.dispose).not.toHaveBeenCalled();
  });

  it('누르는 동안 처음 모양을 보이고 시점 기준(viewKey)은 고른 모양 그대로 둔다', async () => {
    const selected = geometry();
    const first = geometry();
    parseModel
      .mockResolvedValueOnce({ geometry: selected })
      .mockResolvedValueOnce({ geometry: first });
    const hold: ViewerModel = {
      key: 'first',
      url: 'https://example.test/first.glb',
      format: 'glb',
      label: '처음 모양',
    };
    const corner = <button type="button">처음 모양 단추</button>;
    // 시험 도구가 가짜 해석기를 동시에 두 번 불러오면 한쪽에 진짜를 주어, 고른 모양을 다 불러온 뒤 처음 모양을 더한다
    const view = render(<ModelViewer model={model} corner={corner} />);
    await screen.findByTestId('scene');
    view.rerender(
      <ModelViewer model={model} holdModel={hold} corner={corner} />,
    );
    await waitFor(() => expect(parseModel).toHaveBeenCalledTimes(2));
    const scene = screen.getByTestId('scene');
    expect(scene.dataset.geometry).toBe(selected.uuid);
    expect(scene.dataset.viewKey).toBe('a');
    expect(screen.getByRole('button', { name: '처음 모양 단추' })).toBeTruthy();
    view.rerender(
      <ModelViewer model={model} holdModel={hold} holding corner={corner} />,
    );
    expect(screen.getByTestId('scene').dataset.geometry).toBe(first.uuid);
    expect(screen.getByTestId('scene').dataset.viewKey).toBe('a');
    view.unmount();
    expect(selected.dispose).toHaveBeenCalledOnce();
    expect(first.dispose).toHaveBeenCalledOnce();
  });
});

describe('처음 모양 바닥 눈금 (5차 QA 21번)', () => {
  const hold: ViewerModel = {
    key: 'first',
    url: 'https://example.test/first.glb',
    format: 'glb',
    label: '처음 모양',
  };
  const selectedSize = { x: 60, y: 40, z: 30 };
  const firstSize = { x: 40, y: 20, z: 20 };

  async function holdView(holdDimensionsMm?: typeof firstSize) {
    parseModel
      .mockResolvedValueOnce({ geometry: geometry() })
      .mockResolvedValueOnce({ geometry: geometry() });
    // 고른 모양을 다 불러온 뒤 처음 모양을 더한다(위 시험과 같은 까닭)
    const view = render(
      <ModelViewer model={model} dimensionsMm={selectedSize} />,
    );
    await screen.findByTestId('scene');
    view.rerender(
      <ModelViewer
        model={model}
        dimensionsMm={selectedSize}
        holdModel={hold}
        holdDimensionsMm={holdDimensionsMm}
      />,
    );
    await waitFor(() => expect(parseModel).toHaveBeenCalledTimes(2));
    return view;
  }

  it('누르는 동안 처음 모양의 치수로 눈금을 깔고, 떼면 고른 모양의 눈금으로 돌아온다', async () => {
    const view = await holdView(firstSize);
    expect(screen.getByTestId('scene').dataset.grid).toBe('10:60');
    view.rerender(
      <ModelViewer
        model={model}
        dimensionsMm={selectedSize}
        holdModel={hold}
        holdDimensionsMm={firstSize}
        holding
      />,
    );
    expect(screen.getByTestId('scene').dataset.grid).toBe('10:40');
    expect(screen.getByText('바닥 눈금 한 칸 10mm')).toBeTruthy();
    view.rerender(
      <ModelViewer
        model={model}
        dimensionsMm={selectedSize}
        holdModel={hold}
        holdDimensionsMm={firstSize}
      />,
    );
    expect(screen.getByTestId('scene').dataset.grid).toBe('10:60');
  });

  it('처음 모양의 치수를 모르면 누르는 동안 눈금을 걷는다(다른 크기의 눈금을 두지 않는다)', async () => {
    const view = await holdView();
    view.rerender(
      <ModelViewer
        model={model}
        dimensionsMm={selectedSize}
        holdModel={hold}
        holding
      />,
    );
    expect(screen.getByTestId('scene').dataset.grid).toBeUndefined();
  });
});

describe('주소만 새로 받을 때', () => {
  it('같은 모델의 새 주소는 다시 받지 않고 그린 모양과 시점을 그대로 둔다', async () => {
    const mesh = geometry();
    parseModel.mockResolvedValue({ geometry: mesh });
    const view = render(<ModelViewer model={model} />);
    const scene = await screen.findByTestId('scene');
    view.rerender(
      <ModelViewer
        model={{ ...model, url: 'https://example.test/a.stl?renewed' }}
      />,
    );
    await act(async () => {});
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('scene')).toBe(scene);
    expect(scene.dataset.geometry).toBe(mesh.uuid);
    expect(mesh.dispose).not.toHaveBeenCalled();
  });

  it('cacheKey가 같으면 뷰어를 다시 열어도 파일을 다시 받지 않고, 없거나 다르면 받는다 (5차 QA 미술관)', async () => {
    parseModel.mockImplementation(async () => ({ geometry: geometry() }));
    const cachedModel = {
      ...model,
      key: 'exhibit:1',
      cacheKey: 'exhibit:1:/a.stl',
    };
    const first = render(<ModelViewer model={cachedModel} />);
    await screen.findByTestId('scene');
    first.unmount();
    render(
      <ModelViewer
        model={{ ...cachedModel, url: 'https://example.test/a.stl?renewed' }}
      />,
    );
    await screen.findByTestId('scene');
    expect(fetch).toHaveBeenCalledTimes(1);
    cleanup();
    render(
      <ModelViewer model={{ ...cachedModel, cacheKey: 'exhibit:1:/b.stl' }} />,
    );
    await screen.findByTestId('scene');
    expect(fetch).toHaveBeenCalledTimes(2);
    cleanup();
    render(<ModelViewer model={{ ...model, key: 'plain' }} />);
    await screen.findByTestId('scene');
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('읽지 못한 파일은 기억하지 않아 다시 열면 다시 받는다', async () => {
    parseModel.mockRejectedValueOnce(new Error('bad'));
    const cachedModel = {
      ...model,
      key: 'exhibit:2',
      cacheKey: 'exhibit:2:/bad.stl',
    };
    const first = render(<ModelViewer model={cachedModel} />);
    await screen.findByText('3D 미리보기를 불러오지 못했어요.');
    first.unmount();
    parseModel.mockImplementation(async () => ({ geometry: geometry() }));
    render(<ModelViewer model={cachedModel} />);
    await screen.findByTestId('scene');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('받지 못한 모델은 새 주소가 오면 그 주소로 다시 받는다', async () => {
    vi.mocked(fetch)
      // fetch 모의 응답은 필요한 필드만 둔다. 단언을 빼면 TS2345
      .mockResolvedValueOnce({ ok: false, status: 500 } as Response) // NOSONAR
      .mockResolvedValue(response() as Response); // NOSONAR
    parseModel.mockResolvedValue({ geometry: geometry() });
    const view = render(<ModelViewer model={model} />);
    await screen.findByText('3D 미리보기를 불러오지 못했어요.');
    view.rerender(
      <ModelViewer
        model={{ ...model, url: 'https://example.test/a.stl?renewed' }}
      />,
    );
    await screen.findByTestId('scene');
    expect(fetch).toHaveBeenLastCalledWith(
      'https://example.test/a.stl?renewed',
      expect.anything(),
    );
  });
});

it('개발 모드(StrictMode)에서도 그린 모양을 미리 정리하지 않고 제거할 때 정리한다', async () => {
  // StrictMode에서는 vitest가 동적 import에 가짜 파서를 씌우지 못해 실제 파서로 작은 STL을 읽는다
  const stl = new TextEncoder().encode(
    [
      'solid a',
      'facet normal 0 0 1',
      'outer loop',
      'vertex 0 0 0',
      'vertex 1 0 0',
      'vertex 0 1 0',
      'endloop',
      'endfacet',
      'endsolid a',
    ].join('\n'),
  );
  // fetch 모의 응답은 필요한 필드만 둔다. 단언을 빼면 TS2345
  vi.mocked(fetch).mockResolvedValue({ // NOSONAR
    ok: true,
    arrayBuffer: async () => stl.slice().buffer,
  } as Response);
  parseModel.mockImplementation(async () => {
    const { parseModel: real } = await vi.importActual<
      typeof import('../utils/parse-model')
    >('../utils/parse-model');
    return real(stl.slice().buffer, 'stl');
  });
  const dispose = vi.spyOn(BufferGeometry.prototype, 'dispose');
  const view = render(
    <StrictMode>
      <ModelViewer model={model} />
    </StrictMode>,
  );
  const scene = await screen.findByTestId('scene');
  const drawn = scene.dataset.geometry;
  // 같은 모델의 새 주소로 다시 그려도
  view.rerender(
    <StrictMode>
      <ModelViewer
        model={{ ...model, url: 'https://example.test/a.stl?renewed' }}
      />
    </StrictMode>,
  );
  await act(async () => {});
  expect(screen.getByTestId('scene').dataset.geometry).toBe(drawn);
  // 먼저 끊긴 요청에서 읽은 모양만 정리되고, 화면에 그린 모양은 정리되지 않는다
  expect(
    dispose.mock.contexts.some(
      (geometry) => (geometry as BufferGeometry).uuid === drawn,
    ),
  ).toBe(false);
  view.unmount();
  expect(
    dispose.mock.contexts.filter(
      (geometry) => (geometry as BufferGeometry).uuid === drawn,
    ),
  ).toHaveLength(1);
  dispose.mockRestore();
});
