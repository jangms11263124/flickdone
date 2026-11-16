// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { fakeBackend, json } from '@/lib/api/test-backend';
import type { TextToModel } from '../hooks/use-text-to-model';
import type { ModelVersion } from '../utils/model-versions';
import { modelJob, succeededJob } from '../utils/test-model-job';
import { GenStage } from './gen-stage';

// 3D 뷰어 대신 무엇을 보이는지만 글로 남긴다
vi.mock('@/features/model-viewer/components/model-viewer', () => ({
  ModelViewer: ({
    model,
    corner,
  }: {
    model: { key: string; label: string };
    corner?: ReactNode;
  }) => (
    <div data-testid="viewer" data-model-key={model.key}>
      {model.label}
      {corner}
    </div>
  ),
}));

const first: ModelVersion = { job: succeededJob(), base: null };
const shape: ModelVersion = {
  job: succeededJob({ jobId: 'mjb_2', kind: 'SHAPE_EDIT' }),
  base: 0,
};

beforeEach(() => {
  setAccessToken('token');
  fakeBackend({
    'GET /api/v1/model-jobs/mjb_2/preview-url': () =>
      json(200, {
        previewGlbUrl: 'https://storage.example/mjb_2/preview.glb',
        bakedGlbUrl: null,
        conceptImageUrl: null,
        expiresAt: '2099-01-01T00:00:00.000Z',
      }),
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const flowOf = (
  status: 'FAILED' | 'CANCELED' | 'GPU_RUNNING',
  versions: readonly ModelVersion[],
) =>
  ({
    state: { step: 'job', jobId: 'mjb_9', base: versions.length - 1 },
    tracked: { job: modelJob({ jobId: 'mjb_9', status }) },
    versions,
    selected: Math.max(versions.length - 1, 0),
    select: vi.fn(),
  }) as unknown as TextToModel;

describe('GenStage (5차 QA 6번)', () => {
  it.each(['FAILED', 'CANCELED'] as const)(
    '다 만든 모양을 말로 고치다 %s이면 고치기 전 모양을 그대로 보인다',
    async (status) => {
      render(<GenStage flow={flowOf(status, [first, shape])} />);
      // QA7에서 모양 고르기는 제거했다. 실패·중단 뒤에도 고른 수정 모양의 뷰어와 비교 동작은 유지한다
      expect(
        (await screen.findByTestId('viewer')).getAttribute('data-model-key'),
      ).toBe('mjb_2');
      expect(
        screen.getByRole('button', { name: '누르고 있으면 처음 모양' }),
      ).toBeTruthy();
      expect(screen.queryByRole('radio')).toBeNull();
      expect(screen.queryByText('모양을 만들지 못했어요')).toBeNull();
      expect(screen.queryByText('그만 만들었어요')).toBeNull();
    },
  );

  it('처음 만들기가 실패하면 보일 모양이 없어 한 줄로 알린다', () => {
    render(<GenStage flow={flowOf('FAILED', [])} />);
    expect(screen.getByText('모양을 만들지 못했어요')).toBeTruthy();
  });

  it('고치는 중에는 전처럼 만드는 중 화면을 보인다', () => {
    render(<GenStage flow={flowOf('GPU_RUNNING', [first, shape])} />);
    expect(screen.getByText('모양을 만들고 있어요')).toBeTruthy();
  });
});
