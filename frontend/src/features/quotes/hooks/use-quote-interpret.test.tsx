// @vitest-environment jsdom
import { Activity } from 'react';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
} from '@/lib/api/test-backend';
import { RATE_LIMITED_MESSAGE } from '@/features/files/utils/upload-error-message';
import type { InterpretResult } from '../api/quotes-api';
import { interpretResult } from '../utils/test-interpret';
import { useQuoteInterpret, type QuoteInterpret } from './use-quote-interpret';

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const INTERPRET = 'POST /api/v1/quotes/Q-1/interpret';

/** 요청마다 응답을 붙잡아 두는 가짜 백엔드. n번째 respond가 n번째 요청에 답한다 (요청보다 먼저 불러도 된다) */
function heldBackend() {
  const waiting: ((response: Response) => void)[] = [];
  const ready: Response[] = [];
  const calls = fakeBackend({
    [INTERPRET]: () => {
      const response = ready.shift();
      return response
        ? response
        : new Promise<Response>((resolve) => {
            waiting.push(resolve);
          });
    },
  });
  const respond = (response: Response) => {
    const resolve = waiting.shift();
    if (resolve) resolve(response);
    else ready.push(response);
  };
  return { calls, respond };
}

beforeEach(() => setAccessToken('token'));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

/** request가 돌려주는 값: 받은 결과, 실패하거나 보내는 중이면 null */
type Pending = Promise<InterpretResult | null>;

describe('useQuoteInterpret', () => {
  it('요청 글을 보내 결과를 들고, 보내는 중에 다시 눌러도 한 번만 보낸다', async () => {
    const { calls, respond } = heldBackend();
    const { result } = renderHook(() => useQuoteInterpret('Q-1'));

    let first!: Pending;
    let second!: Pending;
    act(() => {
      first = result.current.request('흰색 5개');
      second = result.current.request('흰색 5개');
    });
    expect(result.current.interpreting).toBe(true);
    expect(await second).toBeNull();
    await act(async () => {
      respond(json(200, interpretResult({ round: 1 })));
      await first;
    });

    expect(countCalls(calls, INTERPRET)).toBe(1);
    expect(calls[0].body).toEqual({ text: '흰색 5개' });
    expect(result.current.interpreting).toBe(false);
    expect(result.current.result?.round).toBe(1);
  });

  it('새 결과를 받으면 고친 칸 기록을 비우고, 요청이 실패하면 보이던 결과의 기록을 지킨다', async () => {
    const { respond } = heldBackend();
    const { result } = renderHook(() => useQuoteInterpret('Q-1'));

    act(() => result.current.markEdited(['item:1:quantity'])); // 요청 전에 고친 칸
    let pending!: Pending;
    act(() => {
      pending = result.current.request('흰색');
    });
    await act(async () => {
      respond(json(200, interpretResult()));
      await pending;
    });
    // 해석하는 동안 화면은 조건을 잠그므로, 새 결과에는 고친 칸이 없다
    expect([...result.current.edited]).toEqual([]);

    act(() => result.current.markEdited(['item:1:materialCode'])); // 결과를 받은 뒤 고친 칸
    act(() => {
      pending = result.current.request('다시');
    });
    await act(async () => {
      respond(apiError(429, 'RATE_LIMITED'));
      await pending;
    });
    expect(result.current.error).toBe(RATE_LIMITED_MESSAGE);
    expect(result.current.interpreting).toBe(false);
    expect([...result.current.edited]).toEqual(['item:1:materialCode']);
    expect(result.current.result).not.toBeNull();
  });

  it('결과를 받을 때만 onResult로 알린다 (서버가 저장한 운영자 확인 여부를 화면에 맞추게)', async () => {
    const { respond } = heldBackend();
    const onResult = vi.fn();
    const { result } = renderHook(() => useQuoteInterpret('Q-1', onResult));

    let pending!: Pending;
    act(() => {
      pending = result.current.request('흰색');
    });
    await act(async () => {
      respond(apiError(429, 'RATE_LIMITED'));
      await pending;
    });
    expect(onResult).not.toHaveBeenCalled();

    act(() => {
      pending = result.current.request('흰색');
    });
    await act(async () => {
      respond(json(200, interpretResult({ needsReview: true })));
      await pending;
    });
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(onResult.mock.calls[0][0]).toMatchObject({ needsReview: true });
  });

  it('응답을 기다리는 동안 화면이 숨겨져도(다른 화면으로 갔다 돌아옴) 요청을 끊지 않고 결과를 보여 준다', async () => {
    const { calls, respond } = heldBackend();
    let hook!: QuoteInterpret;
    function Probe() {
      hook = useQuoteInterpret('Q-1');
      return null;
    }
    const view = render(
      <Activity mode="visible">
        <Probe />
      </Activity>,
    );
    let pending!: Pending;
    act(() => {
      pending = hook.request('흰색');
    });
    // Next 16(cacheComponents)은 떠난 화면을 Activity로 숨겨 상태를 남기고 effect는 정리한다
    view.rerender(
      <Activity mode="hidden">
        <Probe />
      </Activity>,
    );
    await act(async () => {
      respond(json(200, interpretResult({ round: 1 })));
      await pending;
    });
    view.rerender(
      <Activity mode="visible">
        <Probe />
      </Activity>,
    );

    expect(await pending).not.toBeNull();
    expect(hook.interpreting).toBe(false);
    expect(hook.result?.round).toBe(1);
    act(() => {
      void hook.request('다시');
    });
    expect(countCalls(calls, INTERPRET)).toBe(2);
  });

  it('이미 견적을 받았으면 견적서로 보낸다', async () => {
    const { respond } = heldBackend();
    const { result } = renderHook(() => useQuoteInterpret('Q-1'));
    let pending!: Pending;
    act(() => {
      pending = result.current.request('흰색');
    });
    await act(async () => {
      respond(apiError(409, 'QUOTE_NOT_EDITABLE'));
      await pending;
    });
    expect(router.replace).toHaveBeenCalledWith('/quotes/Q-1');
  });
});
