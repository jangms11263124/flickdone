// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';
import type { ModelVersion } from '../utils/model-versions';
import { succeededHoleJob } from '../utils/test-model-job';
import { EditUploadedStage, type OriginalModel } from './edit-uploaded-stage';
import type { ModelViewerProps } from './model-viewer-slot';

beforeEach(() => setAccessToken('token'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const original: OriginalModel = {
  fileId: 'fil_1',
  format: 'stl',
  url: 'https://storage.example/fil_1.stl',
  measurements: [
    { term: '크기 (mm)', value: '84.0 × 42.5 × 31.2' },
    { term: '부피', value: '37.9 cm³' },
    { term: '받침 필요 면', value: '34%' },
  ],
};
const edit: ModelVersion = { job: succeededHoleJob(), base: null };

function renderStage(
  props: Partial<Parameters<typeof EditUploadedStage>[0]> = {},
) {
  const onSelect = vi.fn();
  render(
    <EditUploadedStage
      original={original}
      versions={[edit]}
      selected={1}
      onSelect={onSelect}
      {...props}
    />,
  );
  return { onSelect };
}

const terms = () =>
  [...document.querySelectorAll('dd')].map((dd) => dd.textContent);

describe('EditUploadedStage', () => {
  it('수정을 고르면 그 결과 치수, 원본 · 수정 1 고르기 (이름만)', () => {
    const { onSelect } = renderStage();

    expect(
      screen.getByRole('group', { name: '수정 1 3D 미리보기' }),
    ).toBeTruthy();
    expect(terms()).toEqual(['84.0 × 42.5 × 31.2', '37.8 cm³']);
    const picker = screen.getByRole('group', { name: '모양 고르기' });
    expect(
      [...picker.querySelectorAll('label')].map((l) => l.textContent),
    ).toEqual(['원본', '수정 1']);
    expect(
      (screen.getByRole('radio', { name: '수정 1' }) as HTMLInputElement)
        .checked,
    ).toBe(true);

    fireEvent.click(screen.getByRole('radio', { name: '원본' }));
    expect(onSelect).toHaveBeenCalledWith(0);
  });

  it('원본을 고르면 올린 파일 그대로 · 02 분석 치수', () => {
    const viewer = vi.fn((props: ModelViewerProps) => (
      <p>{`${props.model.label} ${props.model.format} ${props.model.url}`}</p>
    ));
    renderStage({ selected: 0, renderViewer: viewer });

    expect(
      screen.getByText('원본 stl https://storage.example/fil_1.stl'),
    ).toBeTruthy();
    expect(terms()).toEqual(['84.0 × 42.5 × 31.2', '37.9 cm³', '34%']);
  });

  it('수정이 없으면 고를 것이 없고, 만드는 중에는 고르기를 잠근다', () => {
    renderStage({ versions: [], selected: 0 });
    expect(screen.queryByRole('group', { name: '모양 고르기' })).toBeNull();
    cleanup();

    renderStage({ disabled: true });
    // 묶음(fieldset)을 끄면 안의 칸이 모두 꺼진다
    expect(
      screen.getByRole('radio', { name: '원본' }).matches(':disabled'),
    ).toBe(true);
  });

  it('뷰어가 있으면 수정의 미리보기 주소를 받고, 실패하면 빨간 문구와 다시 불러오기', async () => {
    let fail = true;
    fakeBackend({
      'GET /api/v1/model-jobs/mjb_1/preview-url': () =>
        fail
          ? apiError(500, 'INTERNAL_ERROR')
          : json(200, {
              previewGlbUrl: 'https://storage.example/mjb_1/preview.glb',
              bakedGlbUrl: null,
              conceptImageUrl: null,
              expiresAt: '2099-01-01T00:00:00.000Z',
            }),
    });
    renderStage({
      renderViewer: (props) => <p>{`url ${props.model.url}`}</p>,
    });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('미리보기를 불러오지 못했어요.');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() =>
      expect(
        screen.getByText('url https://storage.example/mjb_1/preview.glb'),
      ).toBeTruthy(),
    );
  });
});
