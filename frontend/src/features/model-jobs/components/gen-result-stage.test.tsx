// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { countCalls, fakeBackend, json } from '@/lib/api/test-backend';
import type { ModelVersion } from '../utils/model-versions';
import { succeededJob } from '../utils/test-model-job';
import type { ReactElement } from 'react';
import { GenResultStage } from './gen-result-stage';
import { renderJobViewer } from './gen-stage';
import type { ModelViewerProps } from './model-viewer-slot';

const PREVIEW_1 = 'GET /api/v1/model-jobs/mjb_1/preview-url';

const urls = (jobId: string, baked = true) => ({
  previewGlbUrl: `https://storage.example/${jobId}/preview.glb`,
  bakedGlbUrl: baked ? `https://storage.example/${jobId}/baked.glb` : null,
  conceptImageUrl: null,
  expiresAt: '2099-01-01T00:00:00.000Z',
});

const first: ModelVersion = { job: succeededJob(), base: null };
const shape: ModelVersion = {
  job: succeededJob({ jobId: 'mjb_2', kind: 'SHAPE_EDIT' }),
  base: 0,
};
const hole: ModelVersion = {
  job: succeededJob({
    jobId: 'mjb_3',
    kind: 'PRECISE_EDIT',
    plan: {
      generative: null,
      operations: [{ op: 'HOLE', face: 'TOP', diameterMm: 5, through: true }],
    },
  }),
  base: 1,
};
const all = [first, shape, hole];

let calls: ReturnType<typeof fakeBackend>;
beforeEach(() => {
  setAccessToken('token');
  calls = fakeBackend({
    [PREVIEW_1]: () => json(200, urls('mjb_1')),
    'GET /api/v1/model-jobs/mjb_2/preview-url': () => json(200, urls('mjb_2')),
    'GET /api/v1/model-jobs/mjb_3/preview-url': () =>
      json(200, urls('mjb_3', false)),
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderStage(versions: readonly ModelVersion[], selected: number) {
  const onSelect = vi.fn();
  const viewer = vi.fn((props: ModelViewerProps) => (
    <div>
      <p>{`${props.model.label}=${props.model.url ?? '…'}`}</p>
      {props.corner}
    </div>
  ));
  const view = render(
    <GenResultStage
      versions={versions}
      selected={selected}
      onSelect={onSelect}
      renderViewer={viewer}
    />,
  );
  const last = () => viewer.mock.calls.at(-1)?.[0];
  const select = (index: number) =>
    view.rerender(
      <GenResultStage
        versions={versions}
        selected={index}
        onSelect={onSelect}
        renderViewer={viewer}
      />,
    );
  return { onSelect, last, select };
}

describe('GenResultStage', () => {
  it('처음 모양 하나: 출력될 모습(회색) 미리보기 · 치수, 고르기 · 처음 모양 단추 없음', async () => {
    const { last } = renderStage([first], 0);

    await waitFor(() =>
      expect(last()?.model).toEqual({
        key: 'mjb_1',
        url: 'https://storage.example/mjb_1/preview.glb',
        format: 'glb',
        label: '처음 모양',
      }),
    );
    expect(last()?.gridMm).toBe(10);
    // 바닥 눈금은 작업 결과의 실제 크기로 처음부터 깐다 (4차 QA 3번)
    expect(last()?.sizeMm).toEqual(first.job.result.mesh.bboxMm);
    expect(screen.queryByText(/바닥 격자/)).toBeNull();
    expect(last()?.holdModel).toBeNull();
    expect(screen.queryByRole('button', { name: /처음 모양/ })).toBeNull();
    expect(screen.getByText('26.1 × 22.4 × 40.0')).toBeTruthy();
    expect(screen.getByText('36%')).toBeTruthy();
    expect(screen.queryByRole('group', { name: '모양 고르기' })).toBeNull();
  });

  it('말로 만든 결과 뷰어는 받은 실제 크기를 3D 뷰어 치수로 넘겨 바닥 눈금을 깐다 (4차 QA 3번)', () => {
    const sizeMm = { x: 26.1, y: 22.4, z: 40 };
    const viewer = renderJobViewer({
      model: { key: 'mjb_1', url: null, format: 'glb', label: '처음 모양' },
      gridMm: 10,
      sizeMm,
    }) as ReactElement<{ dimensionsMm?: unknown; showDimensions?: boolean }>;
    expect(viewer.props.dimensionsMm).toEqual(sizeMm);
    // 치수 글자는 아래 치수 줄이 보여 뷰어에는 그리지 않는다
    expect(viewer.props.showDimensions).toBe(false);
  });

  it('AI가 그린 색으로 바꾸는 칸은 두지 않는다 (색은 재질에서 고름)', async () => {
    const { last } = renderStage(all, 1);
    await waitFor(() => expect(last()?.model.url).not.toBeNull());
    expect(screen.queryByText('AI가 그린 색')).toBeNull();
    expect(screen.queryByRole('group', { name: '모양 색' })).toBeNull();
    expect(last()?.model.url).toBe('https://storage.example/mjb_2/preview.glb');
  });

  it('고른 모양 하나만 크게, 이력 고르기는 처음 모양과 가장 최근 수정 둘만 이름으로', async () => {
    const { last, onSelect, select } = renderStage(all, 2);

    await waitFor(() =>
      expect(last()?.model).toMatchObject({
        label: '수정 2',
        url: 'https://storage.example/mjb_3/preview.glb',
      }),
    );
    expect(screen.queryByRole('button', { name: /전후 비교/ })).toBeNull();
    // 누르는 동안 보일 처음 모양 주소만 더 받는다
    expect(countCalls(calls, PREVIEW_1)).toBe(1);
    const radios = screen.getAllByRole('radio');
    expect(radios.map((r) => r.closest('label')?.textContent)).toEqual([
      '처음 모양',
      '수정 2',
    ]);
    expect((radios[1] as HTMLInputElement).checked).toBe(true);

    fireEvent.click(screen.getByRole('radio', { name: '처음 모양' }));
    expect(onSelect).toHaveBeenCalledWith(0);

    select(0);
    fireEvent.click(screen.getByRole('radio', { name: '수정 2' }));
    expect(onSelect).toHaveBeenLastCalledWith(2);
  });

  it('모양 고르기는 화면 폭과 관계없이 뷰어 아래 줄을 따로 쓰지 않고 뷰어 위 아래쪽에 얹는다 (미리보기를 크게, !415 리뷰)', async () => {
    renderStage(all, 2);
    const picker = await screen.findByRole('group', { name: '모양 고르기' });
    const overlay = picker.parentElement?.parentElement;
    expect(overlay?.className).toContain('absolute');
    expect(overlay?.className).toContain('bottom-10');
    // 뷰어와 같은 relative 상자 안에 있어 뷰어 높이를 깎지 않고, 좁은 화면은 고르기 줄만큼 뷰어를 늘린다
    expect(overlay?.parentElement?.className).toContain('relative');
    expect(overlay?.parentElement?.className).toContain(
      'max-md:[&_[data-slot=viewer-stage]]:h-80',
    );
    expect(overlay?.parentElement?.textContent).toContain(
      '수정 2=https://storage.example/mjb_3/preview.glb',
    );
  });

  it('수정을 보는 동안 누르고 있으면 처음 모양, 떼면 고른 모양 (카메라는 뷰어가 그대로 둔다, 3차 QA 4번)', async () => {
    const { last, select } = renderStage([first, shape], 1);
    await waitFor(() =>
      expect(last()?.holdModel).toEqual({
        key: 'mjb_1',
        url: 'https://storage.example/mjb_1/preview.glb',
        format: 'glb',
        label: '처음 모양',
      }),
    );
    const button = screen.getByRole('button', {
      name: '누르고 있으면 처음 모양',
    });
    expect(last()?.holding).toBe(false);

    fireEvent.pointerDown(button);
    expect(last()?.holding).toBe(true);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(last()?.model.label).toBe('수정 1');
    fireEvent.pointerUp(button);
    expect(last()?.holding).toBe(false);

    // 한 번 눌렀다 떼도(클릭) 켜진 채로 남지 않는다
    fireEvent.click(button);
    expect(last()?.holding).toBe(false);

    // 키보드는 Space를 누르는 동안
    fireEvent.keyDown(button, { key: ' ' });
    expect(last()?.holding).toBe(true);
    fireEvent.keyUp(button, { key: ' ' });
    expect(last()?.holding).toBe(false);

    // 누른 채 포커스를 잃으면 놓는다
    fireEvent.pointerDown(button);
    fireEvent.blur(button);
    expect(last()?.holding).toBe(false);

    // 누른 채 처음 모양을 고르면 단추가 사라지고 누르던 것도 놓는다
    fireEvent.pointerDown(button);
    select(0);
    expect(last()?.holding).toBe(false);
    expect(screen.queryByRole('button', { name: /처음 모양/ })).toBeNull();
  });

  it('뷰어가 못 열면 그 모양의 주소를 다시 받는다', async () => {
    const { last } = renderStage([first], 0);
    await waitFor(() => expect(last()?.model.url).not.toBeNull());

    act(() => last()?.onLoadError?.('mjb_1'));
    await waitFor(() => expect(countCalls(calls, PREVIEW_1)).toBe(2));
  });

  it('뷰어가 없으면 미리보기 주소를 받지 않고 자리 표시만 그린다', () => {
    render(
      <GenResultStage
        versions={[first, shape]}
        selected={1}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getAllByText('3D 미리보기는 준비 중이에요')).toHaveLength(1);
    expect(
      screen.getByRole('group', { name: '수정 1 3D 미리보기' }),
    ).toBeTruthy();
    expect(calls).toHaveLength(0);
  });
});
