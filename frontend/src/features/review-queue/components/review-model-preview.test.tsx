// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { BufferGeometry } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSessionStore } from '@/features/auth/stores/session-store';
import type { UserRole } from '@/features/auth/types/session';
import {
  previewAnalysis,
  previewDownload,
  previewFile,
} from '@/features/model-viewer/utils/test-preview';
import { setAccessToken } from '@/lib/api';
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';
import {
  manualDeletedItem,
  pricedItem,
  richDetail,
  unpricedItem,
} from './review-queue.fixtures';
import { ReviewTaskSelection } from './review-task-selection';

vi.mock('@/features/model-viewer/utils/parse-model', () => ({
  parseModel: async () => ({ geometry: new BufferGeometry() }),
}));
vi.mock('next/dynamic', () => ({
  default: () =>
    function Scene({ label }: { label: string }) {
      return <div>{label} 미리보기</div>;
    },
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setAccessToken(null);
  useSessionStore.setState({ status: 'guest', user: null });
});

function setup(role: UserRole) {
  setAccessToken('staff-test-token');
  useSessionStore.setState({
    status: 'authenticated',
    user: {
      publicId: 'usr_staff',
      name: null,
      phone: null,
      email: 'staff@example.test',
      role,
    },
  });
  render(
    <ReviewTaskSelection
      state={{
        status: 'ready',
        data: richDetail({
          items: [pricedItem(), unpricedItem(), manualDeletedItem()],
        }),
        loadedAt: 0,
        refreshing: false,
        stale: false,
      }}
      retry={vi.fn()}
      refresh={vi.fn()}
      clearHref="/ops/reviews"
    />,
  );
}

function routes(fileId: string) {
  const path = `/api/v1/files/${fileId}`;
  return {
    [`GET ${path}`]: () => json(200, { ...previewFile, fileId }),
    [`GET ${path}/analysis`]: () => json(200, previewAnalysis),
    [`GET ${path}/download-url`]: () =>
      json(200, {
        ...previewDownload(),
        url: `https://storage.example.test/${fileId}`,
      }),
    [`GET /${fileId}`]: () => new Response(new Uint8Array([1, 2, 3])),
  };
}

function modelButton(itemNo: number) {
  return within(
    screen.getByRole('listitem', { name: `품목 ${itemNo}` }),
  ).getByRole('button', { name: '3D 모델 보기' });
}

describe('검토 품목 3D 모델', () => {
  it.each(['OPERATOR', 'ADMIN'] as const)(
    '%s가 선택한 모델만 PREVIEW로 불러온다',
    async (role) => {
      const calls = fakeBackend(routes('file-1'));
      setup(role);
      expect(calls).toHaveLength(0);
      fireEvent.click(modelButton(1));
      const dialog = within(
        screen.getByRole('dialog', { name: '품목 1 3D 모델' }),
      );
      await dialog.findByText('bracket.stl 미리보기');
      expect(
        calls.some(({ path }) => path === '/api/v1/files/file-1/analysis'),
      ).toBe(true);
      const download = calls.find(({ path }) =>
        path.endsWith('/download-url?purpose=PREVIEW'),
      );
      expect(download?.path).toBe(
        '/api/v1/files/file-1/download-url?purpose=PREVIEW',
      );
      expect(download?.headers.get('Authorization')).toBe(
        'Bearer staff-test-token',
      );
      expect(calls.every(({ path }) => !path.includes('file-2'))).toBe(true);
      expect(
        calls
          .find(({ path }) => path === '/file-1')
          ?.headers.has('Authorization'),
      ).toBe(false);
    },
  );

  it('닫은 품목의 늦은 응답이 다음 품목으로 섞이지 않는다', async () => {
    let releaseFirst!: () => void;
    const pending = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const calls = fakeBackend({
      ...routes('file-1'),
      ...routes('file-2'),
      'GET /api/v1/files/file-1': async () => {
        await pending;
        return json(200, { ...previewFile, fileId: 'file-1' });
      },
    });
    setup('OPERATOR');
    fireEvent.click(modelButton(1));
    await waitFor(() =>
      expect(calls.some(({ path }) => path === '/api/v1/files/file-1')).toBe(
        true,
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    fireEvent.click(modelButton(2));
    const dialog = within(
      screen.getByRole('dialog', { name: '품목 2 3D 모델' }),
    );
    await dialog.findByText('broken.stl 미리보기');
    await act(async () => releaseFirst());
    expect(dialog.queryByText('bracket.stl 미리보기')).toBeNull();
    expect(calls.some(({ path }) => path.includes('file-1/download-url'))).toBe(
      false,
    );
  });

  it('삭제된 품목에는 버튼을 표시하지 않고 서버 권한 오류를 안내한다', async () => {
    const calls = fakeBackend({
      ...routes('file-1'),
      'GET /api/v1/files/file-1/download-url': () => apiError(403, 'FORBIDDEN'),
    });
    setup('OPERATOR');
    expect(
      within(screen.getByRole('listitem', { name: '품목 3' })).queryByRole(
        'button',
        { name: '3D 모델 보기' },
      ),
    ).toBeNull();
    fireEvent.click(modelButton(1));
    const alert = await within(screen.getByRole('dialog')).findByRole('alert');
    expect(alert.textContent).toContain('접근 권한을 확인해주세요');
    expect(
      calls.some(({ path }) => path === '/file-1' || path.includes('file-3')),
    ).toBe(false);
  });
});
