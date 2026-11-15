// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { BufferGeometry } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { json, type BackendCall } from '@/lib/api/test-backend';
import { useSessionStore } from '@/features/auth/stores/session-store';
import { writeMadeModel } from '@/features/model-jobs/utils/gen-limit';
import { succeededJob } from '@/features/model-jobs/utils/test-model-job';
import { sseBackend } from '@/lib/api/test-sse';
import type { DraftQuote } from '../api/quotes-api';
import { draftQuote, finishes, materials } from '../utils/test-interpret';
import { QuoteEdit } from './quote-edit';

// router는 그릴 때마다 같은 것이어야 한다 (견적 다시 읽기가 router에 묶여 있다)
const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  useParams: () => ({ quoteNo: 'Q-1' }),
  usePathname: () => '/quotes/Q-1/edit',
}));
vi.mock('next/dynamic', () => ({
  default: () =>
    function Scene() {
      return <div data-testid="scene" />;
    },
}));
// 3D 뷰어의 파일 해석은 따로 시험한다 (parse-model.test). 여기서는 모양 하나를 돌려준다
vi.mock('@/features/model-viewer/utils/parse-model', () => ({
  parseModel: async () => ({ geometry: new BufferGeometry() }),
}));

/** 재질 · 수량을 고른 파일 하나 */
const oneFileQuote = (): DraftQuote => {
  const quote = draftQuote();
  return { ...quote, items: [quote.items[0]] };
};

let quote: DraftQuote;
let analysis: object;

function renderScreen(
  routes: Record<string, (call: BackendCall) => Response> = {},
) {
  const server = sseBackend({
    'GET /api/v1/quotes/Q-1': () => json(200, quote),
    'GET /api/v1/materials': () => json(200, { items: materials }),
    'GET /api/v1/finishes': () => json(200, { items: finishes }),
    'GET /api/v1/files/fil_1/analysis': () => json(200, analysis),
    'POST /api/v1/quotes/Q-1/estimate': () => json(503, {}),
    'GET /api/v1/model-jobs/mjb_1': () => json(200, succeededJob()),
    'GET /api/v1/model-jobs/mjb_1/preview-url': () =>
      json(200, {
        previewGlbUrl: 'https://storage.example/mjb_1/preview.glb',
        bakedGlbUrl: null,
        conceptImageUrl: null,
        expiresAt: '2099-01-01T00:00:00.000Z',
      }),
    'GET /mjb_1/preview.glb': () => new Response(new ArrayBuffer(8)),
    ...routes,
  });
  render(<QuoteEdit />);
  return server;
}

beforeEach(() => {
  setAccessToken('token');
  useSessionStore.setState({
    status: 'authenticated',
    user: {
      publicId: 'usr_1',
      email: 'test@example.test',
      name: null,
      role: 'CUSTOMER',
    },
  } as Parameters<typeof useSessionStore.setState>[0]);
  quote = oneFileQuote();
  analysis = { status: 'SUCCEEDED', bboxMm: { x: 1, y: 1, z: 1 } };
  router.replace.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe('QuoteEdit: 모델 준비는 첫 화면에서 한다 (4차 QA 4번)', () => {
  it('늘 제작 조건 화면이고 AI 대화 · 입력창이 없다', async () => {
    renderScreen();
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: '조건을 고르고 견적을 받아주세요',
      }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('textbox', { name: 'AI에게 보낼 글' }),
    ).toBeNull();
    expect(screen.queryByRole('log', { name: 'AI 대화' })).toBeNull();
  });

  it('품목이 없는 견적을 열면 버리고 첫 화면으로 간다', async () => {
    quote = { ...draftQuote(), items: [] };
    const server = renderScreen({
      'DELETE /api/v1/quotes/Q-1': () => new Response(null, { status: 204 }),
    });
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith('/quote/new'),
    );
    expect(
      server.calls.filter(
        (c) => c.method === 'DELETE' && c.path === '/api/v1/quotes/Q-1',
      ),
    ).toHaveLength(1);
  });

  it('첫 화면에서 확정한 모델은 분석이 끝나기 전까지 확정할 때 보던 모양을 보인다 (3차 QA 2번)', async () => {
    analysis = { status: 'RUNNING' };
    writeMadeModel('Q-1', {
      fileId: 'fil_1',
      jobId: 'mjb_1',
      name: '아기 고양이 피규어',
    });
    renderScreen();

    await screen.findByRole('heading', {
      level: 1,
      name: '조건을 고르고 견적을 받아주세요',
    });
    await waitFor(() => expect(screen.queryByTestId('scene')).not.toBeNull());
    expect(screen.queryByText('미리보기를 준비하고 있어요.')).toBeNull();
  });
});
