// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { BufferGeometry } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpsOrderDetailPage from '@/app/backoffice/(console)/ops/orders/[orderNo]/page';
import { useSessionStore } from '@/features/auth/stores/session-store';
import {
  previewAnalysis,
  previewDownload,
  previewFile,
} from '@/features/model-viewer/utils/test-preview';
import {
  CATALOG,
  orderDetail,
  orderItem,
} from '@/features/orders/utils/test-order';
import { statusEvent } from '@/features/order-timeline/utils/test-status-events';
import { setAccessToken } from '@/lib/api';
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';

vi.mock('@/features/model-viewer/utils/parse-model', () => ({
  parseModel: async () => ({ geometry: new BufferGeometry() }),
}));
vi.mock('next/dynamic', () => ({
  default: () =>
    function Scene({ label }: { label: string }) {
      return <div>{label} 미리보기</div>;
    },
}));
const navigation = vi.hoisted(() => ({ orderNo: 'ORD-261020-0003' }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ orderNo: navigation.orderNo }),
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

const ORDER_NO = 'ORD-261020-0003';
const PATH = `/api/v1/orders/${ORDER_NO}`;
const FIRST = `${ORDER_NO}-01`;
const SECOND = `${ORDER_NO}-02`;
const pageBody = <T,>(items: T[]) =>
  json(200, { items, page: 1, size: 100, total: items.length });

function fileRoutes(fileId: string) {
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

function setup(routes: Parameters<typeof fakeBackend>[0] = {}) {
  const calls = fakeBackend({
    [`GET ${PATH}`]: () =>
      json(
        200,
        orderDetail({
          items: [
            orderItem({
              itemNo: FIRST,
              fileId: 'fil_one',
              fileName: 'bracket.stl',
            }),
            orderItem({
              itemNo: SECOND,
              fileId: 'fil_two',
              fileName: null,
            }),
          ],
        }),
      ),
    [`GET ${PATH}/status-events`]: () => pageBody([statusEvent(1)]),
    [`GET ${PATH}/payments`]: () => pageBody([]),
    'GET /api/v1/materials': () => json(200, CATALOG.materials),
    'GET /api/v1/finishes': () => json(200, CATALOG.finishes),
    ...routes,
  });
  render(<OpsOrderDetailPage />);
  return calls;
}

beforeEach(() => {
  setAccessToken('staff-test-token');
  useSessionStore.setState({
    status: 'authenticated',
    user: {
      publicId: 'usr_staff',
      name: null,
      phone: null,
      email: 'staff@example.test',
      role: 'OPERATOR',
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setAccessToken(null);
  useSessionStore.setState({ status: 'guest', user: null });
});

describe('운영자 주문 상세 3D 모델', () => {
  it('품목마다 버튼이 있고, 누르기 전에는 파일 요청을 보내지 않는다', async () => {
    const calls = setup(fileRoutes('fil_one'));
    await screen.findByRole('button', { name: `${FIRST} 3D 모델 보기` });
    expect(
      screen.getByRole('button', { name: `${SECOND} 3D 모델 보기` }),
    ).toBeTruthy();
    expect(calls.some(({ path }) => path.startsWith('/api/v1/files/'))).toBe(
      false,
    );
  });

  it('누른 품목의 파일만 PREVIEW로 불러와 보여준다', async () => {
    const calls = setup(fileRoutes('fil_one'));
    fireEvent.click(
      await screen.findByRole('button', { name: `${FIRST} 3D 모델 보기` }),
    );
    const dialog = within(
      screen.getByRole('dialog', { name: `${FIRST} 3D 모델` }),
    );
    await dialog.findByText('bracket 미리보기');
    const download = calls.find(({ path }) =>
      path.endsWith('/download-url?purpose=PREVIEW'),
    );
    expect(download?.path).toBe(
      '/api/v1/files/fil_one/download-url?purpose=PREVIEW',
    );
    expect(download?.headers.get('Authorization')).toBe(
      'Bearer staff-test-token',
    );
    expect(calls.every(({ path }) => !path.includes('fil_two'))).toBe(true);
  });

  it('파일 이름이 없으면 품목 번호로 이름을 보인다', async () => {
    setup(fileRoutes('fil_two'));
    fireEvent.click(
      await screen.findByRole('button', { name: `${SECOND} 3D 모델 보기` }),
    );
    const dialog = within(
      screen.getByRole('dialog', { name: `${SECOND} 3D 모델` }),
    );
    await dialog.findByText(`${SECOND} 미리보기`);
  });

  it('지워진 파일이면 창 안에서 알린다', async () => {
    setup({
      'GET /api/v1/files/fil_one': () => apiError(410, 'FILE_DELETED'),
      'GET /api/v1/files/fil_one/analysis': () => apiError(410, 'FILE_DELETED'),
    });
    fireEvent.click(
      await screen.findByRole('button', { name: `${FIRST} 3D 모델 보기` }),
    );
    const alert = await within(screen.getByRole('dialog')).findByRole('alert');
    expect(alert.textContent).toMatch(
      /삭제된 파일|볼 수 없어요|불러오지 못했어요/,
    );
  });
});
