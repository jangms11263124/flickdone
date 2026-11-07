// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RECONNECT_MS, SILENCE_MS, setAccessToken } from '@/lib/api';
import { apiError, countCalls } from '@/lib/api/test-backend';
import { sseBackend } from '@/lib/api/test-sse';
import { useQuoteEvents } from './use-quote-events';

const EVENTS = 'GET /api/v1/quotes/Q-1/events';

/** 미뤄 둔 타이머와 응답을 흘려보낸다 */
const tick = async (ms = 0) => {
  await act(() => vi.advanceTimersByTimeAsync(ms));
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  setAccessToken('token');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useQuoteEvents', () => {
  it('열리면 한 번 다시 읽고, QUOTE_UPDATED를 받을 때마다 다시 읽는다. 연결 유지 줄로는 읽지 않는다', async () => {
    const server = sseBackend({});
    const onUpdate = vi.fn();
    renderHook(() => useQuoteEvents('Q-1', true, onUpdate));
    await tick();

    expect(countCalls(server.calls, EVENTS)).toBe(1);
    expect(
      server.calls
        .find((c) => c.path.endsWith('/events'))
        ?.headers.get('Authorization'),
    ).toBe('Bearer token');
    expect(onUpdate).toHaveBeenCalledTimes(1);

    act(() => server.ping());
    await tick();
    expect(onUpdate).toHaveBeenCalledTimes(1);

    act(() => server.push('QUOTE_UPDATED'));
    await tick();
    expect(onUpdate).toHaveBeenCalledTimes(2);
  });

  it('연결 유지 줄(: ping)이 오는 동안은 그대로 두고, 60초 동안 아무것도 없으면 닫고 다시 열어 다시 읽는다', async () => {
    const server = sseBackend({});
    const onUpdate = vi.fn();
    renderHook(() => useQuoteEvents('Q-1', true, onUpdate));
    await tick();

    await tick(SILENCE_MS - 1000);
    act(() => server.ping());
    await tick(SILENCE_MS - 1000);
    expect(countCalls(server.calls, EVENTS)).toBe(1);

    await tick(1000);
    for (let i = 0; i < 5; i += 1) await tick(10);
    expect(countCalls(server.calls, EVENTS)).toBe(2);
    expect(server.open('quotes')).toBe(1);
    expect(onUpdate).toHaveBeenCalledTimes(2);
  });

  it('서버가 연결을 닫으면 곧 다시 열고, 그사이 놓친 신호를 메우게 다시 읽는다', async () => {
    const server = sseBackend({});
    const onUpdate = vi.fn();
    renderHook(() => useQuoteEvents('Q-1', true, onUpdate));
    await tick();

    act(() => server.close('quotes'));
    await tick();
    expect(countCalls(server.calls, EVENTS)).toBe(1);
    await tick(RECONNECT_MS[0]);
    expect(countCalls(server.calls, EVENTS)).toBe(2);
    expect(onUpdate).toHaveBeenCalledTimes(2);
  });

  it.each([
    [404, 'NOT_FOUND'],
    [403, 'FORBIDDEN'],
  ])('%i이면 스트림을 열지 않고 다시 시도하지 않는다', async (status, code) => {
    const server = sseBackend({ [EVENTS]: () => apiError(status, code) });
    const onUpdate = vi.fn();
    renderHook(() => useQuoteEvents('Q-1', true, onUpdate));
    await tick();
    await tick(60_000);

    expect(countCalls(server.calls, EVENTS)).toBe(1);
    expect(server.open()).toBe(0);
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('연결이 실패하면 간격을 늘려 다시 연다', async () => {
    const server = sseBackend({
      [EVENTS]: () => apiError(503, 'SERVICE_UNAVAILABLE'),
    });
    renderHook(() => useQuoteEvents('Q-1', true, vi.fn()));
    await tick();
    expect(countCalls(server.calls, EVENTS)).toBe(1);
    await tick(RECONNECT_MS[0]);
    expect(countCalls(server.calls, EVENTS)).toBe(2);
    await tick(RECONNECT_MS[1] - 1);
    expect(countCalls(server.calls, EVENTS)).toBe(2);
    await tick(1);
    expect(countCalls(server.calls, EVENTS)).toBe(3);
  });

  it('꺼지거나 화면을 떠나면 연결을 닫는다', async () => {
    const server = sseBackend({});
    const view = renderHook(
      ({ enabled }) => useQuoteEvents('Q-1', enabled, vi.fn()),
      { initialProps: { enabled: false } },
    );
    await tick();
    expect(countCalls(server.calls, EVENTS)).toBe(0);

    view.rerender({ enabled: true });
    await tick();
    expect(server.open('quotes')).toBe(1);
    view.rerender({ enabled: false });
    await tick();
    expect(server.open('quotes')).toBe(0);

    view.rerender({ enabled: true });
    await tick();
    expect(server.open('quotes')).toBe(1);
    view.unmount();
    await tick();
    expect(server.open('quotes')).toBe(0);
    await tick(60_000);
    expect(countCalls(server.calls, EVENTS)).toBe(2);
  });

  it('다시 읽는 동안 신호가 몰려 오면 끝난 뒤 한 번만 더 읽는다', async () => {
    const server = sseBackend({});
    const resolvers: (() => void)[] = [];
    const onUpdate = vi.fn(
      () => new Promise<void>((resolve) => resolvers.push(resolve)),
    );
    renderHook(() => useQuoteEvents('Q-1', true, onUpdate));
    await tick();
    expect(onUpdate).toHaveBeenCalledTimes(1);

    act(() => {
      server.push('QUOTE_UPDATED');
      server.push('QUOTE_UPDATED');
      server.push('QUOTE_UPDATED');
    });
    await tick();
    expect(onUpdate).toHaveBeenCalledTimes(1);

    act(() => resolvers[0]?.());
    await tick();
    expect(onUpdate).toHaveBeenCalledTimes(2);
    act(() => resolvers[1]?.());
    await tick();
    expect(onUpdate).toHaveBeenCalledTimes(2);
  });
});
