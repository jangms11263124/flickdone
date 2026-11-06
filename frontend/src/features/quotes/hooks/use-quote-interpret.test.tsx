// @vitest-environment jsdom
import { Activity } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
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
import {
  draftWith,
  interpretResult,
  interpretation,
} from '../utils/test-interpret';
import { useDraftQuote } from './use-draft-quote';
import {
  INTERPRET_POLL_MS,
  INTERPRET_WAIT_LIMIT_MS,
  useQuoteInterpret,
} from './use-quote-interpret';

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const INTERPRET = 'POST /api/v1/quotes/Q-1/interpret';
const GET = 'GET /api/v1/quotes/Q-1';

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
    const { result } = renderHook(() => useQuoteInterpret('Q-1', { onResult }));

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
    // Next 16(cacheComponents)은 떠난 화면을 Activity로 숨겨 상태를 남기고 effect는 정리한다
    let mode: 'visible' | 'hidden' = 'visible';
    const { result, rerender } = renderHook(() => useQuoteInterpret('Q-1'), {
      wrapper: ({ children }) => <Activity mode={mode}>{children}</Activity>,
    });
    let pending!: Pending;
    act(() => {
      pending = result.current.request('흰색');
    });
    mode = 'hidden';
    rerender();
    await act(async () => {
      respond(json(200, interpretResult({ round: 1 })));
      await pending;
    });
    mode = 'visible';
    rerender();

    expect(await pending).not.toBeNull();
    expect(result.current.interpreting).toBe(false);
    expect(result.current.result?.round).toBe(1);
    act(() => {
      void result.current.request('다시');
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

/** 제작 조건 화면처럼 불러온 견적의 interpretation으로 해석 상태를 되살린다 */
function useRestoredScreen() {
  const draft = useDraftQuote('Q-1');
  const ai = useQuoteInterpret('Q-1', {
    quote: draft.quote,
    reload: draft.reload,
  });
  return { draft, ai };
}

/** 조회 응답을 차례대로 돌려주고, 다 쓰면 마지막 응답을 되풀이한다 */
function quoteResponses(...quotes: ReturnType<typeof draftWith>[]) {
  let index = 0;
  return () => json(200, quotes[Math.min(index++, quotes.length - 1)]);
}

/** 기다리는 시간을 지나 그사이 요청의 응답까지 반영한다 */
async function wait(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

const QUESTION = '[이름]님, 원하는 색을 알려 주세요.';
const RUNNING = draftWith(
  interpretation({ round: 2, inProgress: true, baseVersion: null }),
);
const DONE = {
  ...draftWith(interpretation({ round: 2, questions: [QUESTION] })),
  needsReview: true,
};

describe('useQuoteInterpret 새로고침 뒤 되살리기', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('불러온 견적의 마지막 회차로 질문을 되살리고, interpret를 다시 부르지 않는다', async () => {
    const calls = fakeBackend({
      [GET]: quoteResponses(
        draftWith(interpretation({ round: 1, questions: [QUESTION] })),
      ),
    });
    const { result } = renderHook(useRestoredScreen);
    await wait(0);

    expect(result.current.ai.restored).toBe(true);
    expect(result.current.ai.interpreting).toBe(false);
    expect(result.current.ai.result).toMatchObject({
      round: 1,
      questions: [QUESTION],
      items: [],
    });
    await wait(INTERPRET_POLL_MS * 2);
    expect(countCalls(calls, GET)).toBe(1);
    expect(countCalls(calls, INTERPRET)).toBe(0);
  });

  it('되살린 뒤 고객이 조건을 고쳐 견적 판이 바뀌면 질문을 숨긴다', async () => {
    const restored = draftWith(
      interpretation({ round: 1, questions: [QUESTION] }),
    );
    fakeBackend({
      [GET]: quoteResponses(restored),
      'PATCH /api/v1/quotes/Q-1/items/1': () =>
        json(200, { ...restored, baseVersion: 'v2' }),
    });
    const { result } = renderHook(useRestoredScreen);
    await wait(0);
    expect(result.current.ai.result?.questions).toEqual([QUESTION]);

    await act(() => result.current.draft.updateItem(1, { quantity: 3 }));
    expect(result.current.ai.restored).toBe(true);
    expect(result.current.ai.result?.questions).toEqual([]);
  });

  it('해석이 진행 중이면 interpret 대신 몇 초 간격으로 견적을 다시 읽고, 끝나면 그 회차를 되살린다', async () => {
    const calls = fakeBackend({
      [GET]: quoteResponses(RUNNING, RUNNING, DONE),
    });
    const { result } = renderHook(useRestoredScreen);
    await wait(0);

    // 기다리는 동안은 해석할 때처럼 잠그고, 보내지 않는다 (409 INTERPRET_IN_PROGRESS)
    expect(result.current.ai.interpreting).toBe(true);
    expect(result.current.ai.result).toBeNull();
    let sent: InterpretResult | null = interpretResult();
    await act(async () => {
      sent = await result.current.ai.request('흰색');
    });
    expect(sent).toBeNull();

    await wait(INTERPRET_POLL_MS - 1);
    expect(countCalls(calls, GET)).toBe(1);
    await wait(1);
    expect(countCalls(calls, GET)).toBe(2);
    expect(result.current.ai.interpreting).toBe(true);

    await wait(INTERPRET_POLL_MS);
    expect(countCalls(calls, GET)).toBe(3);
    expect(result.current.ai.interpreting).toBe(false);
    expect(result.current.ai.result?.questions).toEqual([QUESTION]);
    // 해석이 저장한 운영자 확인 여부도 다시 읽은 견적으로 맞춰진다
    expect(result.current.draft.quote?.needsReview).toBe(true);

    await wait(INTERPRET_POLL_MS * 3);
    expect(countCalls(calls, GET)).toBe(3);
    expect(countCalls(calls, INTERPRET)).toBe(0);
  });

  it('다시 읽기가 실패해도 이어서 읽는다', async () => {
    let failed = false;
    const answer = quoteResponses(RUNNING, RUNNING, DONE);
    const calls = fakeBackend({
      [GET]: () => {
        if (countCalls(calls, GET) === 2 && !failed) {
          failed = true;
          return apiError(503, 'SERVICE_UNAVAILABLE');
        }
        return answer();
      },
    });
    const { result } = renderHook(useRestoredScreen);
    await wait(0);
    await wait(INTERPRET_POLL_MS);
    expect(failed).toBe(true);
    expect(result.current.ai.interpreting).toBe(true);

    await wait(INTERPRET_POLL_MS);
    expect(result.current.ai.interpreting).toBe(true);
    await wait(INTERPRET_POLL_MS);
    expect(countCalls(calls, GET)).toBe(4);
    expect(result.current.ai.interpreting).toBe(false);
    expect(result.current.ai.restored).toBe(true);
  });

  it('서버가 진행 중으로 보는 20분을 기다려도 끝났다는 응답을 못 받으면(다시 읽기가 계속 실패) 잠금을 풀고 안내한다', async () => {
    let loaded = false;
    const calls = fakeBackend({
      [GET]: () => {
        if (loaded) return apiError(503, 'SERVICE_UNAVAILABLE');
        loaded = true;
        return json(200, RUNNING);
      },
      [INTERPRET]: () => apiError(409, 'INTERPRET_IN_PROGRESS'),
    });
    const { result } = renderHook(useRestoredScreen);
    await wait(0);
    expect(result.current.ai.interpreting).toBe(true);

    // 다시 읽기는 한 번에 하나씩 잡히므로 간격마다 기다린다 (20분 동안 읽은 뒤 다음 차례에 멈춘다)
    for (let i = 0; i <= INTERPRET_WAIT_LIMIT_MS / INTERPRET_POLL_MS; i++) {
      await wait(INTERPRET_POLL_MS);
    }
    expect(result.current.ai.interpreting).toBe(false);
    expect(result.current.ai.error).toBe(
      'AI 제안을 받지 못했어요. 잠시 후 다시 시도해주세요.',
    );
    const reads = countCalls(calls, GET);
    await wait(INTERPRET_POLL_MS * 3);
    expect(countCalls(calls, GET)).toBe(reads);

    // 다시 보냈는데 아직 진행 중이면 그 회차를 다시 기다린다
    await act(async () => {
      await result.current.ai.request('흰색');
    });
    await wait(0);
    expect(result.current.ai.error).toBeNull();
    expect(result.current.ai.interpreting).toBe(true);
  });

  it('화면이 숨겨진 동안은 기다린 시간으로 세지 않고, 돌아오면 먼저 다시 읽는다', async () => {
    const calls = fakeBackend({ [GET]: quoteResponses(RUNNING, DONE) });
    let mode: 'visible' | 'hidden' = 'visible';
    const { result, rerender } = renderHook(useRestoredScreen, {
      wrapper: ({ children }) => <Activity mode={mode}>{children}</Activity>,
    });
    await wait(0);
    expect(result.current.ai.interpreting).toBe(true);

    mode = 'hidden';
    rerender();
    await wait(INTERPRET_WAIT_LIMIT_MS * 2);
    expect(countCalls(calls, GET)).toBe(1);

    // 다시 보이면 견적을 다시 읽어(불러오기 effect · 다음 읽기) 끝난 회차를 되살린다
    mode = 'visible';
    rerender();
    await wait(INTERPRET_POLL_MS);
    expect(countCalls(calls, GET)).toBeGreaterThan(1);
    expect(result.current.ai.error).toBeNull();
    expect(result.current.ai.result?.questions).toEqual([QUESTION]);
  });

  it('보낸 해석이 이미 진행 중(409 INTERPRET_IN_PROGRESS)이면 오류 대신 견적을 다시 읽어 기다린다', async () => {
    const calls = fakeBackend({
      [GET]: quoteResponses(draftWith(null), RUNNING, DONE),
      [INTERPRET]: () => apiError(409, 'INTERPRET_IN_PROGRESS'),
    });
    const { result } = renderHook(useRestoredScreen);
    await wait(0);
    expect(result.current.ai.result).toBeNull();

    await act(async () => {
      await result.current.ai.request('흰색');
    });
    await wait(0);
    expect(result.current.ai.error).toBeNull();
    expect(result.current.ai.interpreting).toBe(true);
    expect(countCalls(calls, GET)).toBe(2);

    await wait(INTERPRET_POLL_MS);
    expect(result.current.ai.interpreting).toBe(false);
    expect(result.current.ai.result?.questions).toEqual([QUESTION]);
    expect(countCalls(calls, INTERPRET)).toBe(1);
  });

  it('이 화면에서 받은 결과(제안 있음)는 그 뒤 같은 회차를 다시 읽어도 그대로 보인다', async () => {
    const received = interpretResult({
      round: 2,
      items: [{ itemNo: 2, fields: { quantity: 3 }, evidence: {} }],
    });
    fakeBackend({
      [GET]: quoteResponses(draftWith(null), DONE),
      [INTERPRET]: () => json(200, received),
    });
    const { result } = renderHook(useRestoredScreen);
    await wait(0);
    await act(async () => {
      await result.current.ai.request('3개');
    });
    await act(() => result.current.draft.reload());

    expect(result.current.ai.restored).toBe(false);
    expect(result.current.ai.result).toEqual(received);
  });
});

describe('useQuoteInterpret 남은 회차', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('불러온 견적의 회차 한도로 남은 회차를 세고, 다 쓰면 한도로 본다', async () => {
    const calls = fakeBackend({
      [GET]: quoteResponses(
        draftWith(interpretation({ round: 1, maxRounds: 2 })),
      ),
      [INTERPRET]: () => json(200, interpretResult({ round: 2 })),
    });
    const { result } = renderHook(useRestoredScreen);
    await wait(0);
    expect(result.current.ai.roundsLeft).toBe(1);
    expect(result.current.ai.limitReached).toBe(false);

    await act(async () => {
      await result.current.ai.request('10개로 바꿔줘');
    });
    // 서버는 한도에 닿은 회차의 응답에는 roundLimitReached를 넣지 않는다. 회차로 센다
    expect(result.current.ai.result?.roundLimitReached).toBeUndefined();
    expect(result.current.ai.roundsLeft).toBe(0);
    expect(result.current.ai.limitReached).toBe(true);
    // 한도를 이미 알아 견적을 다시 읽지 않는다
    expect(countCalls(calls, GET)).toBe(1);
  });

  it('해석 기록 없이 연 화면은 처음 해석한 뒤 견적을 한 번만 읽어 한도를 알아 둔다', async () => {
    let round = 0;
    const calls = fakeBackend({
      [GET]: quoteResponses(
        draftWith(null),
        draftWith(interpretation({ round: 1, maxRounds: 3 })),
      ),
      [INTERPRET]: () => {
        round += 1;
        return json(200, interpretResult({ round }));
      },
    });
    const { result } = renderHook(useRestoredScreen);
    await wait(0);
    expect(result.current.ai.roundsLeft).toBeNull();

    await act(async () => {
      await result.current.ai.request('흰색 5개');
    });
    await wait(0);
    expect(result.current.ai.roundsLeft).toBe(2);

    await act(async () => {
      await result.current.ai.request('10개로 바꿔줘');
    });
    await wait(0);
    expect(result.current.ai.roundsLeft).toBe(1);
    expect(countCalls(calls, GET)).toBe(2);
  });

  it('한도를 읽지 못하면 남은 회차를 모르는 채로 두고, 서버가 한도라고 하면 막는다', async () => {
    fakeBackend({
      [GET]: quoteResponses(draftWith(interpretation({ maxRounds: null }))),
      [INTERPRET]: () =>
        json(
          200,
          interpretResult({
            round: 1,
            roundLimitReached: true,
            manualInputRequired: true,
          }),
        ),
    });
    const { result } = renderHook(useRestoredScreen);
    await wait(0);
    expect(result.current.ai.roundsLeft).toBeNull();
    expect(result.current.ai.limitReached).toBe(false);

    await act(async () => {
      await result.current.ai.request('10개로 바꿔줘');
    });
    expect(result.current.ai.roundsLeft).toBeNull();
    expect(result.current.ai.limitReached).toBe(true);
  });
});
