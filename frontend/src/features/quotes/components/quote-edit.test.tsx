// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { useSessionStore } from '@/features/auth/stores/session-store';
import {
  previewFile,
  previewDownload,
} from '@/features/model-viewer/utils/test-preview';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';
import type { FileAnalysis } from '@/features/files/api/files-api';
import type { DraftQuote } from '../api/quotes-api';
import {
  draftWith,
  finishes,
  interpretation,
  materials,
} from '../utils/test-interpret';
import { QuoteEdit } from './quote-edit';

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  useParams: () => ({ quoteNo: 'Q-1' }),
  usePathname: () => '/quotes/Q-1/edit',
}));
vi.mock('next/dynamic', () => ({
  default: () =>
    function Scene() {
      return <div data-testid="connected-scene" />;
    },
}));

const INTERPRET = 'POST /api/v1/quotes/Q-1/interpret';

const ANALYSIS: FileAnalysis = {
  status: 'SUCCEEDED',
  attempts: 1,
  failureReason: null,
  measuredTarget: 'ORIGINAL',
  repairStatus: 'NOT_NEEDED',
  bboxMm: { x: 42, y: 30, z: 18 },
  volumeMm3: 8400,
  surfaceAreaMm2: null,
  overhangRatio: 0.1,
  isWatertight: true,
  isManifold: true,
  hasSelfIntersection: false,
  computable: true,
  notice: null,
  canRetry: false,
};

/** 두 파일 모두 재질 · 수량을 고른 견적. 잠금이 아니면 견적 받기를 누를 수 있다 */
function readyQuote(saved: Parameters<typeof draftWith>[0]): DraftQuote {
  const quote = draftWith(saved);
  quote.items[1].options = { ...quote.items[0].options };
  return quote;
}

/** 02 화면이 부르는 것만 답하는 가짜 백엔드. 금액 미리보기는 실패로 두어 화면만 본다 */
function renderScreen(quote: DraftQuote) {
  const calls = fakeBackend({
    'GET /api/v1/quotes/Q-1': () => json(200, quote),
    'GET /api/v1/materials': () => json(200, { items: materials }),
    'GET /api/v1/finishes': () => json(200, { items: finishes }),
    'GET /api/v1/files/fil_1/analysis': () => json(200, ANALYSIS),
    'GET /api/v1/files/fil_2/analysis': () => json(200, ANALYSIS),
  });
  render(<QuoteEdit />);
  return calls;
}

// 잠긴 fieldset 안의 칸도 잠긴 것으로 친다 (input.disabled는 제 속성만 본다)
const isDisabled = (element: HTMLElement) => element.matches(':disabled');

beforeEach(() => {
  setAccessToken('token');
  useSessionStore.setState({
    status: 'authenticated',
    user: {
      publicId: 'usr_1',
      email: 'test@example.test',
      name: null,
      phone: null,
      role: 'CUSTOMER',
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('QuoteEdit 새로고침 뒤 AI 해석', () => {
  it('해석이 진행 중이면 해석할 때처럼 조건 · 파일 추가 · 견적 받기를 잠그고 interpret를 부르지 않는다', async () => {
    const calls = renderScreen(
      readyQuote(
        interpretation({ round: 1, inProgress: true, baseVersion: null }),
      ),
    );

    await screen.findByText('AI가 요청 글을 읽고 있어요.', { exact: false });
    const material = await screen.findByRole('radio', {
      name: '스탠다드 그레이',
    });
    expect(isDisabled(material)).toBe(true);
    expect(isDisabled(screen.getByRole('button', { name: '파일 추가' }))).toBe(
      true,
    );
    expect(isDisabled(screen.getByRole('button', { name: /견적 받기/ }))).toBe(
      true,
    );
    expect(countCalls(calls, INTERPRET)).toBe(0);
  });

  it('끝난 회차를 되살리면 잠그지 않고 질문을 보이며, 화면을 열 때 interpret를 부르지 않는다', async () => {
    const calls = renderScreen(
      readyQuote(interpretation({ questions: ['도색 색상을 알려 주세요.'] })),
    );

    await screen.findByText('도색 색상을 알려 주세요.');
    const material = await screen.findByRole('radio', {
      name: '스탠다드 그레이',
    });
    expect(isDisabled(material)).toBe(false);
    expect(isDisabled(screen.getByRole('button', { name: '파일 추가' }))).toBe(
      false,
    );
    // 두 파일이 준비됐으니 분석 상태를 받으면 견적 받기를 누를 수 있다 (잠금 단언이 다른 까닭으로 통과하지 않게)
    await waitFor(() =>
      expect(
        isDisabled(screen.getByRole('button', { name: /견적 받기/ })),
      ).toBe(false),
    );
    expect(
      screen.queryByText('AI가 요청 글을 읽고 있어요.', { exact: false }),
    ).toBeNull();
    expect(countCalls(calls, INTERPRET)).toBe(0);
  });
});

describe('QuoteEdit 재질 · 후처리 목록 실패', () => {
  it('빨간 상자 없이 문구 옆에 옅은 파랑 다시 불러오기를 둔다', async () => {
    fakeBackend({
      'GET /api/v1/quotes/Q-1': () => json(200, readyQuote(null)),
      'GET /api/v1/materials': () => apiError(503, 'SERVICE_UNAVAILABLE'),
      'GET /api/v1/finishes': () => json(200, { items: finishes }),
      'GET /api/v1/files/fil_1/analysis': () => json(200, ANALYSIS),
      'GET /api/v1/files/fil_2/analysis': () => json(200, ANALYSIS),
    });
    render(<QuoteEdit />);

    const retry = await screen.findByRole('button', { name: '다시 불러오기' });
    // 다시 할 수 있는 오류는 빨간 상자 안에 버튼을 두지 않는다 (docs/ui-rules.md 2.3)
    expect(retry.dataset.variant).toBe('soft');
    expect(retry.closest('[role="alert"]')?.className).not.toContain(
      'bg-danger-bg',
    );
  });
});

describe('QuoteEdit 준비 중 기능', () => {
  it("도면 · 사양서 첨부는 꺼진 버튼 글자 안에 '준비 중'을 붙인다", async () => {
    renderScreen(readyQuote(null));

    // 옆에 따로 적지 않고 버튼 이름에 함께 읽힌다 (docs/ui-rules.md 2.8)
    const spec = await screen.findByRole('button', {
      name: '도면 · 사양서 첨부 · 준비 중',
    });
    expect(isDisabled(spec)).toBe(true);
  });
});

describe('QuoteEdit 3D 뷰어 연결', () => {
  it('선택 파일만 미리 보고 기존 분석 조회로 계산 불가 bboxMm도 한 번만 표시한다', async () => {
    const calls = fakeBackend({
      'GET /api/v1/quotes/Q-1': () => json(200, readyQuote(null)),
      'GET /api/v1/materials': () => json(200, { items: materials }),
      'GET /api/v1/finishes': () => json(200, { items: finishes }),
      'GET /api/v1/files/fil_1/analysis': () =>
        json(200, { ...ANALYSIS, computable: false }),
      'GET /api/v1/files/fil_2/analysis': () => json(200, ANALYSIS),
      'GET /api/v1/files/fil_1': () =>
        json(200, { ...previewFile, format: 'STL' }),
      'GET /api/v1/files/fil_1/download-url': () =>
        json(200, previewDownload('ORIGINAL')),
      'GET /preview': () =>
        new Response(
          'solid sample\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 1\nendloop\nendfacet\nendsolid sample',
        ),
    });
    render(<QuoteEdit />);
    await screen.findByTestId('connected-scene');
    expect(screen.getAllByText('42.0 × 30.0 × 18.0')).toHaveLength(1);
    expect(screen.getByText('원본 파일 단위: inch')).toBeTruthy();
    expect(countCalls(calls, 'GET /api/v1/files/fil_1/analysis')).toBe(1);
    expect(countCalls(calls, 'GET /api/v1/files/fil_2/analysis')).toBe(1);
    // 처음 분석 응답을 받으면 서버 미리보기 생성 여부를 한 번 더 확인할 수 있습니다.
    expect(
      countCalls(calls, 'GET /api/v1/files/fil_1/download-url'),
    ).toBeGreaterThanOrEqual(1);
    expect(
      countCalls(calls, 'GET /api/v1/files/fil_1/download-url'),
    ).toBeLessThanOrEqual(2);
    expect(countCalls(calls, 'GET /api/v1/files/fil_2/download-url')).toBe(0);
  });
});
