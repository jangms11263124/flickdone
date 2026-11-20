// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
  type BackendCall,
} from '@/lib/api/test-backend';
import type {
  DraftQuote,
  ItemOptionsPatch,
  QuotePatch,
} from '../api/quotes-api';
import { useDraftQuote } from './use-draft-quote';

// 렌더마다 같은 객체여야 훅의 다시 읽기가 반복되지 않는다
const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

type Gate = { opened: Promise<void>; open: () => void };

/** 열 때까지 응답을 붙잡아 두는 문. 응답이 오는 순서를 테스트에서 정한다 */
function gate(): Gate {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

function initialQuote(): DraftQuote {
  return {
    quoteNo: 'Q-1',
    status: 'DRAFT',
    requestText: null,
    customerNote: null,
    requestedDueDate: null,
    needsReview: false,
    baseVersion: 'v1',
    items: [1, 2].map((itemNo) => ({
      itemNo,
      file: { fileId: `fil_${itemNo}`, name: `${itemNo}.stl` },
      draftOptions: null,
      options: {
        materialCode: 'STD_GREY',
        quantity: 5,
        finishCodes: [],
        layerHeightMm: null,
      },
    })),
    specFile: null,
    interpretation: null,
  };
}

/** 저장할 때마다 바뀌는 견적 판: v1 → v2 → … */
const nextVersion = (version: string) => `v${Number(version.slice(1)) + 1}`;

/**
 * 견적 하나를 들고 있는 가짜 백엔드. 저장하면 견적 판(baseVersion)이 바뀐다. 문(gate)이 있으면 열릴 때까지 응답을 붙잡는다(undefined는 바로 응답).
 * GET은 요청받은 순간의 값을, PATCH는 문이 열려 처리된 뒤의 값을 돌려준다
 */
function quoteBackend({
  gets = [],
  patches = [],
  rejectItemPatch = false,
  parseSpec = false,
}: {
  gets?: (Gate | undefined)[];
  patches?: (Gate | undefined)[];
  rejectItemPatch?: boolean;
  /** 사양서를 붙이면 서버가 읽어 2번 품목 · 희망 수령일을 덮어쓴다 (2차 QA 39) */
  parseSpec?: boolean;
} = {}) {
  const server = initialQuote();
  const calls = fakeBackend({
    'GET /api/v1/quotes/Q-1': async () => {
      const snapshot = structuredClone(server);
      await gets.shift()?.opened;
      return json(200, snapshot);
    },
    'PATCH /api/v1/quotes/Q-1/items/1': async (call) => {
      await patches.shift()?.opened;
      if (rejectItemPatch) return apiError(400, 'MATERIAL_FINISH_INCOMPATIBLE');
      const item = server.items[0];
      item.options = { ...item.options, ...(call.body as ItemOptionsPatch) };
      server.baseVersion = nextVersion(server.baseVersion);
      return json(200, structuredClone(server));
    },
    'PATCH /api/v1/quotes/Q-1': async (call) => {
      await patches.shift()?.opened;
      const body = call.body as QuotePatch;
      if (body.specFileId !== undefined) {
        server.specFile = body.specFileId
          ? { fileId: body.specFileId, name: 'spec.pdf', interpreted: false }
          : null;
        if (body.specFileId && parseSpec) {
          server.specFile = {
            fileId: body.specFileId,
            name: 'spec.pdf',
            interpreted: true,
            parsed: {
              status: 'PARSED',
              fields: ['materialCode', 'quantity', 'requestedDueDate'],
              complete: true,
            },
          };
          server.items[1].options = {
            ...server.items[1].options,
            materialCode: 'CLEAR',
            quantity: 12,
          };
          server.requestedDueDate = '2026-12-01';
        }
      } else {
        server.requestedDueDate = body.requestedDueDate ?? null;
      }
      server.baseVersion = nextVersion(server.baseVersion);
      return json(200, structuredClone(server));
    },
    'POST /api/v1/quotes/Q-1/items': (call) => {
      const { fileId } = call.body as { fileId: string };
      server.items.push({
        itemNo: 3,
        file: { fileId, name: '3.stl' },
        draftOptions: null,
        options: initialQuote().items[0].options,
      });
      return json(201, { itemNo: 3 });
    },
  });
  return { server, calls };
}

const firstOptions = (quote: DraftQuote | null) => quote?.items[0]?.options;
const itemPatches = (calls: BackendCall[]) =>
  calls
    .filter((c) => c.method === 'PATCH' && c.path.includes('/items/'))
    .map((c) => c.body);

async function renderLoaded() {
  const hook = renderHook(() => useDraftQuote('Q-1'));
  await waitFor(() => expect(hook.result.current.quote).not.toBeNull());
  return hook;
}

beforeEach(() => setAccessToken('token'));
// vitest globals를 켜지 않아 Testing Library가 알아서 정리하지 않는다. 앞 테스트의 훅을 내린다
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('useDraftQuote 빈 견적 버리기 (3차 QA 1번)', () => {
  const empty = () => ({ ...initialQuote(), items: [] });

  it('견적을 버리고 새 견적 시작 화면으로 간다. 이미 없는 견적(404)도 시작 화면으로 간다', async () => {
    for (const deleted of [
      () => new Response(null, { status: 204 }),
      () => apiError(404, 'NOT_FOUND'),
    ]) {
      router.replace.mockClear();
      const calls = fakeBackend({
        'GET /api/v1/quotes/Q-1': () => json(200, empty()),
        'DELETE /api/v1/quotes/Q-1': deleted,
      });
      const hook = await renderLoaded();
      await act(() => hook.result.current.discardEmpty());
      expect(countCalls(calls, 'DELETE /api/v1/quotes/Q-1')).toBe(1);
      expect(router.replace).toHaveBeenCalledWith('/quote/new');
      cleanup();
    }
  });

  it('받은 견적(409)이면 이 화면에 남고 다시 읽는다', async () => {
    router.replace.mockClear();
    const calls = fakeBackend({
      'GET /api/v1/quotes/Q-1': () => json(200, empty()),
      'DELETE /api/v1/quotes/Q-1': () => apiError(409, 'QUOTE_NOT_EDITABLE'),
    });
    const hook = await renderLoaded();
    await act(() => hook.result.current.discardEmpty());
    expect(router.replace).not.toHaveBeenCalledWith('/quote/new');
    await waitFor(() =>
      expect(countCalls(calls, 'GET /api/v1/quotes/Q-1')).toBe(2),
    );
  });
});

describe('useDraftQuote', () => {
  it('같은 품목을 연달아 바꾸면 차례대로 보내 늦게 온 앞 응답이 마지막 값을 덮지 않는다', async () => {
    const first = gate();
    const second = gate();
    const { server, calls } = quoteBackend({ patches: [first, second] });
    const { result } = await renderLoaded();

    act(() => {
      void result.current.updateItem(1, { quantity: 10 });
      void result.current.updateItem(1, { quantity: 20 });
    });
    expect(firstOptions(result.current.quote)?.quantity).toBe(20);
    // 앞 저장이 끝나기 전에는 다음 저장을 보내지 않는다
    await waitFor(() => expect(itemPatches(calls)).toEqual([{ quantity: 10 }]));

    // 앞 응답(수량 10)은 이미 지난 값이라 화면에 넣지 않는다
    await act(async () => first.open());
    await waitFor(() =>
      expect(itemPatches(calls)).toEqual([{ quantity: 10 }, { quantity: 20 }]),
    );
    expect(firstOptions(result.current.quote)?.quantity).toBe(20);

    await act(async () => second.open());
    await waitFor(() => expect(result.current.saving).toBe(false));
    expect(firstOptions(result.current.quote)?.quantity).toBe(20);
    expect(server.items[0].options.quantity).toBe(20);
  });

  it('희망일을 저장하는 사이 파일을 넣어 예전 목록이 늦게 와도 새 날짜를 지킨다', async () => {
    const saveDue = gate();
    const staleGet = gate();
    const { server, calls } = quoteBackend({
      gets: [undefined, staleGet],
      patches: [saveDue],
    });
    const { result } = await renderLoaded();

    let added: Promise<boolean> | undefined;
    act(() => {
      void result.current.setDueDate('2099-11-20');
      added = result.current.addFile('fil_3');
    });
    // 다시 읽기는 희망일 저장이 처리되기 전에 읽어 예전 날짜(null)를 들고 있다
    await waitFor(() =>
      expect(countCalls(calls, 'GET /api/v1/quotes/Q-1')).toBe(2),
    );

    await act(async () => saveDue.open());
    await waitFor(() => expect(server.requestedDueDate).toBe('2099-11-20'));
    await act(async () => {
      staleGet.open();
      await added;
    });

    expect(result.current.quote?.items).toHaveLength(3);
    expect(result.current.quote?.requestedDueDate).toBe('2099-11-20');
  });

  it('사양서를 붙이면 서버가 읽어 넣은 조건 · 희망 수령일로 화면을 맞추고, 붙이는 사이 고친 품목은 지킨다 (2차 QA 39)', async () => {
    const attachSpec = gate();
    quoteBackend({ patches: [attachSpec], parseSpec: true });
    const { result } = await renderLoaded();

    let attached: Promise<void> | undefined;
    act(() => {
      attached = result.current.setSpecFile('fil_spec');
      void result.current.updateItem(1, { quantity: 9 });
    });
    await act(async () => {
      attachSpec.open();
      await attached;
    });
    expect(result.current.quote?.items[1]?.options).toMatchObject({
      materialCode: 'CLEAR',
      quantity: 12,
    });
    expect(result.current.quote?.requestedDueDate).toBe('2026-12-01');
    expect(result.current.quote?.specFile?.parsed?.status).toBe('PARSED');
    // 붙이는 사이 고친 1번 품목은 붙이기 응답(고치기 전 값)으로 되돌리지 않는다
    await waitFor(() => expect(result.current.saving).toBe(false));
    expect(firstOptions(result.current.quote)?.quantity).toBe(9);
  });

  it('사양서는 붙이기 응답의 specFile로 맞추고, 붙이는 사이 읽은 예전 견적이 늦게 와도 지킨다', async () => {
    const attachSpec = gate();
    const staleGet = gate();
    const { calls } = quoteBackend({
      gets: [undefined, staleGet],
      patches: [attachSpec],
    });
    const { result } = await renderLoaded();

    let attached: Promise<void> | undefined;
    act(() => {
      attached = result.current.setSpecFile('fil_spec');
      void result.current.reload();
    });
    // 다시 읽기는 사양서를 붙이기 전에 읽어 specFile이 null이다
    await waitFor(() =>
      expect(countCalls(calls, 'GET /api/v1/quotes/Q-1')).toBe(2),
    );
    await act(async () => {
      attachSpec.open();
      await attached;
    });
    const spec = { fileId: 'fil_spec', name: 'spec.pdf', interpreted: false };
    expect(result.current.quote?.specFile).toEqual(spec);
    await act(async () => staleGet.open());
    expect(result.current.quote?.specFile).toEqual(spec);

    // AI가 다른 사양서를 읽은 것으로는 바꾸지 않는다
    act(() => result.current.markSpecInterpreted('fil_other'));
    expect(result.current.quote?.specFile?.interpreted).toBe(false);
    act(() => result.current.markSpecInterpreted('fil_spec'));
    expect(result.current.quote?.specFile?.interpreted).toBe(true);

    await act(() => result.current.setSpecFile(null));
    expect(result.current.quote?.specFile).toBeNull();
  });

  it('AI 해석이 저장한 운영자 확인 여부를 다시 읽지 않고 화면 값에 맞춘다', async () => {
    const { calls } = quoteBackend();
    const { result } = await renderLoaded();
    const before = result.current.quote;

    act(() => result.current.setNeedsReview(false));
    expect(result.current.quote).toBe(before); // 같은 값이면 그대로

    act(() => result.current.setNeedsReview(true));
    expect(result.current.quote?.needsReview).toBe(true);
    expect(result.current.quote?.items).toEqual(before?.items);
    expect(countCalls(calls, 'GET /api/v1/quotes/Q-1')).toBe(1);
  });

  it('저장 응답의 견적 판(baseVersion)으로 맞춘다 (AI 해석 뒤 견적이 바뀌었는지 보게)', async () => {
    quoteBackend();
    const { result } = await renderLoaded();
    expect(result.current.quote?.baseVersion).toBe('v1');

    await act(() => result.current.updateItem(1, { quantity: 10 }));
    expect(result.current.quote?.baseVersion).toBe('v2');
    await act(() => result.current.setDueDate('2099-11-06'));
    expect(result.current.quote?.baseVersion).toBe('v3');
  });

  it('저장이 실패하면 안내하고 화면을 서버 값으로 되돌린다', async () => {
    const { server } = quoteBackend({ rejectItemPatch: true });
    const { result } = await renderLoaded();

    act(() => {
      void result.current.updateItem(1, { materialCode: 'CLEAR' });
    });
    // 저장 전에 화면에 먼저 보인다
    expect(firstOptions(result.current.quote)?.materialCode).toBe('CLEAR');

    await waitFor(() =>
      expect(firstOptions(result.current.quote)?.materialCode).toBe('STD_GREY'),
    );
    expect(result.current.saveError).not.toBeNull();
    expect(server.items[0].options.materialCode).toBe('STD_GREY');
  });

  it('저장이 실패하면 서버 값으로 되돌리는 동안에도 저장 중으로 둔다', async () => {
    const revert = gate();
    quoteBackend({ rejectItemPatch: true, gets: [undefined, revert] });
    const { result } = await renderLoaded();

    act(() => {
      void result.current.updateItem(1, { materialCode: 'CLEAR' });
    });
    await waitFor(() => expect(result.current.saveError).not.toBeNull());
    // 화면은 아직 저장되지 않은 값(CLEAR)이라 미리보기 · 견적 받기를 기다리게 한다
    expect(firstOptions(result.current.quote)?.materialCode).toBe('CLEAR');
    expect(result.current.saving).toBe(true);

    await act(async () => revert.open());
    await waitFor(() => expect(result.current.saving).toBe(false));
    expect(firstOptions(result.current.quote)?.materialCode).toBe('STD_GREY');
  });

  it('비회원이 받은 견적이 운영자 검토 대상(401 LOGIN_REQUIRED)이면 로그인으로 보내고 제작 조건으로 돌아오게 한다', async () => {
    setAccessToken(null);
    fakeBackend({
      'GET /api/v1/quotes/Q-1': () => json(200, initialQuote()),
      'POST /api/v1/quotes/Q-1/finalize': () => apiError(401, 'LOGIN_REQUIRED'),
      // 비회원이라 refresh 쿠키가 없다
      'POST /api/v1/auth/refresh': () => apiError(401, 'UNAUTHORIZED'),
    });
    const { result } = await renderLoaded();

    act(() => result.current.finalize());

    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith(
        '/login?next=%2Fquotes%2FQ-1%2Fedit&reason=review',
      ),
    );
    expect(result.current.finalizeError).toBeNull();
  });

  it('서버가 운영자 확인을 요구하면(409) 확인 창을 잇고, 확인받은 뒤 새 키 · acceptReview로 다시 보낸다', async () => {
    router.push.mockClear();
    let confirmed = false;
    const calls = fakeBackend({
      'GET /api/v1/quotes/Q-1': () => json(200, initialQuote()),
      'POST /api/v1/quotes/Q-1/finalize': (call) =>
        (call.body as { acceptReview?: boolean } | undefined)?.acceptReview
          ? json(201, { quoteNo: 'Q-1', status: 'IN_REVIEW' })
          : apiError(409, 'REVIEW_CONFIRMATION_REQUIRED'),
    });
    const { result } = await renderLoaded();

    act(() =>
      result.current.finalize(false, () => {
        confirmed = true;
      }),
    );
    await waitFor(() => expect(confirmed).toBe(true));
    expect(result.current.finalizeError).toBeNull();
    expect(router.push).not.toHaveBeenCalledWith('/quotes/Q-1');

    act(() => result.current.finalize(true));
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith('/quotes/Q-1'),
    );
    const sent = calls.filter((c) => c.path === '/api/v1/quotes/Q-1/finalize');
    expect(sent.map((c) => c.body)).toEqual([{}, { acceptReview: true }]);
    expect(sent[0]?.headers.get('Idempotency-Key')).not.toBe(
      sent[1]?.headers.get('Idempotency-Key'),
    );
  });
});
