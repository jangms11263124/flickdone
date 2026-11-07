// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { useSessionStore } from '@/features/auth/stores/session-store';
import type { FileAnalysis } from '@/features/files/api/files-api';
import { previewAnalysis } from '@/features/model-viewer/utils/test-preview';
import { countCalls, json } from '@/lib/api/test-backend';
import { sseBackend } from '@/lib/api/test-sse';
import type { DraftQuote } from '../api/quotes-api';
import { draftQuote, finishes, materials } from '../utils/test-interpret';
import { QuoteEdit } from './quote-edit';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useParams: () => ({ quoteNo: 'Q-1' }),
  usePathname: () => '/quotes/Q-1/edit',
}));
vi.mock('next/dynamic', () => ({
  default: () =>
    function Scene() {
      return <div data-testid="connected-scene" />;
    },
}));

const ANALYSIS = 'GET /api/v1/files/fil_1/analysis';
const EVENTS = 'GET /api/v1/quotes/Q-1/events';

/** 재질 · 수량을 고른 파일 하나 */
function singleQuote(): DraftQuote {
  const quote = draftQuote();
  return { ...quote, items: [quote.items[0]] };
}

/** 분석 조회가 지금 돌려줄 상태를 바꿔 가며 쓰는 02 가짜 서버 */
function server(first: FileAnalysis['status']) {
  let status = first;
  const backend = sseBackend({
    'GET /api/v1/quotes/Q-1': () => json(200, singleQuote()),
    'GET /api/v1/materials': () => json(200, { items: materials }),
    'GET /api/v1/finishes': () => json(200, { items: finishes }),
    [ANALYSIS]: () =>
      json(200, {
        ...previewAnalysis,
        status,
        bboxMm: status === 'SUCCEEDED' ? previewAnalysis.bboxMm : null,
      }),
  });
  return {
    ...backend,
    /** 분석 워커가 끝내고 신호를 보낸다 */
    finish(next: FileAnalysis['status']) {
      status = next;
      act(() => backend.push('QUOTE_UPDATED'));
    },
    /** 끝냈지만 신호가 오지 않는다(유실) */
    finishQuietly(next: FileAnalysis['status']) {
      status = next;
    },
  };
}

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
});

describe('QuoteEdit 견적 변경 신호 (docs/api.md 5장 GET /quotes/{quoteNo}/events)', () => {
  it.each(['SUCCEEDED', 'FAILED'] as const)(
    '분석 중에는 신호를 열어 두고, 분석 %s 신호를 받으면 3초를 기다리지 않고 바로 다시 읽은 뒤 닫는다',
    async (result) => {
      const api = server('QUEUED');
      render(<QuoteEdit />);
      await waitFor(() => expect(api.open('quotes')).toBe(1));
      // 연결이 열리면 그사이 끝났을 수 있어 한 번 다시 읽는다
      await waitFor(() => expect(countCalls(api.calls, ANALYSIS)).toBe(2));

      api.finish(result);

      // 3초 다시 읽기보다 먼저 받는다
      await waitFor(() => expect(countCalls(api.calls, ANALYSIS)).toBe(3), {
        timeout: 1500,
      });
      // 받은 결과로 분석이 끝난 것을 알고 연결을 닫는다
      await waitFor(() => expect(api.open('quotes')).toBe(0));
      expect(countCalls(api.calls, EVENTS)).toBe(1);
    },
  );

  it('분석이 이미 끝난 견적은 신호를 열지 않는다', async () => {
    const api = server('SUCCEEDED');
    render(<QuoteEdit />);
    await waitFor(() => expect(countCalls(api.calls, ANALYSIS)).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(countCalls(api.calls, EVENTS)).toBe(0);
  });

  it('신호를 놓쳐도 3초마다 다시 읽어 분석 결과를 받는다', async () => {
    const api = server('RUNNING');
    render(<QuoteEdit />);
    await waitFor(() => expect(api.open('quotes')).toBe(1));
    await waitFor(() => expect(countCalls(api.calls, ANALYSIS)).toBe(2));

    // 신호 없이 끝난다
    api.finishQuietly('SUCCEEDED');

    await waitFor(() => expect(api.open('quotes')).toBe(0), {
      timeout: 4000,
    });
    expect(countCalls(api.calls, ANALYSIS)).toBe(3);
  });
});
