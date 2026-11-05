// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAsyncResource } from './use-async-resource';

afterEach(cleanup);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const settle = () => act(async () => {});

describe('useAsyncResource', () => {
  it('불러오는 중에서 받은 데이터로 바뀐다', async () => {
    const { result } = renderHook(() =>
      useAsyncResource('A', async () => 'data-A'),
    );

    expect(result.current.state).toEqual({ status: 'loading' });
    await settle();

    expect(result.current.state).toEqual({
      status: 'ready',
      data: 'data-A',
      stale: false,
    });
  });

  it('실패하면 오류를 그대로 담고, 다시 받기는 불러오는 중을 거쳐 성공한다', async () => {
    const failure = new Error('network');
    let fail = true;
    const load = vi.fn(async () => {
      if (fail) throw failure;
      return 'ok';
    });
    const { result } = renderHook(() => useAsyncResource('A', load));
    await settle();

    expect(result.current.state).toEqual({ status: 'error', error: failure });

    fail = false;
    act(() => result.current.reload());
    expect(result.current.state).toEqual({ status: 'loading' });
    await settle();

    expect(result.current.state).toEqual({
      status: 'ready',
      data: 'ok',
      stale: false,
    });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('키가 바뀌면 앞 데이터를 숨기고 앞 요청을 취소하며 늦게 온 앞 응답은 반영하지 않는다', async () => {
    const replies: Record<string, ReturnType<typeof deferred<string>>> = {};
    const signals: Record<string, AbortSignal> = {};
    const load = (key: string) => (signal: AbortSignal) => {
      signals[key] = signal;
      replies[key] = deferred<string>();
      return replies[key].promise;
    };
    const { result, rerender } = renderHook(
      ({ key }) => useAsyncResource(key, load(key)),
      { initialProps: { key: 'A' } },
    );
    await settle();
    await act(async () => replies.A.resolve('data-A'));
    expect(result.current.state).toEqual({
      status: 'ready',
      data: 'data-A',
      stale: false,
    });

    rerender({ key: 'B' });

    expect(result.current.state).toEqual({ status: 'loading' });
    expect(signals.A.aborted).toBe(true);
    expect(signals.B.aborted).toBe(false);

    await act(async () => replies.A.resolve('late-A'));
    expect(result.current.state).toEqual({ status: 'loading' });

    await act(async () => replies.B.resolve('data-B'));
    expect(result.current.state).toEqual({
      status: 'ready',
      data: 'data-B',
      stale: false,
    });
  });

  it('새로 받는 중에 키가 바뀌어 취소된 요청의 오류는 반영하지 않는다', async () => {
    const first = deferred<string>();
    const { result, rerender } = renderHook(
      ({ key }) =>
        useAsyncResource(key, () =>
          key === 'A' ? first.promise : Promise.resolve('data-B'),
        ),
      { initialProps: { key: 'A' } },
    );
    await settle();
    rerender({ key: 'B' });
    await settle();

    await act(async () => first.reject(new Error('aborted A')));

    expect(result.current.state).toEqual({
      status: 'ready',
      data: 'data-B',
      stale: false,
    });
  });

  it('화면을 떠나면 진행 중인 요청을 취소한다', async () => {
    let signal!: AbortSignal;
    const { unmount } = renderHook(() =>
      useAsyncResource('A', (next) => {
        signal = next;
        return new Promise<string>(() => {});
      }),
    );
    await settle();

    expect(signal.aborted).toBe(false);
    unmount();
    expect(signal.aborted).toBe(true);
  });

  it('refreshToken이 바뀌면 보이던 데이터를 둔 채 조용히 다시 받아 바꾼다', async () => {
    const replies: ReturnType<typeof deferred<string>>[] = [];
    const load = vi.fn(() => {
      const reply = deferred<string>();
      replies.push(reply);
      return reply.promise;
    });
    const { result, rerender } = renderHook(
      ({ token }) => useAsyncResource('A', load, token),
      { initialProps: { token: 0 } },
    );
    await act(async () => replies[0].resolve('v1'));

    rerender({ token: 1 });

    expect(result.current.state).toEqual({
      status: 'ready',
      data: 'v1',
      stale: false,
    });
    expect(load).toHaveBeenCalledTimes(2);

    await act(async () => replies[1].resolve('v2'));
    expect(result.current.state).toEqual({
      status: 'ready',
      data: 'v2',
      stale: false,
    });
  });

  it('조용히 다시 받다 실패해도 보이던 데이터는 지우지 않고 최신이 아님(stale)으로 표시한다', async () => {
    let fail = false;
    const load = vi.fn(async () => {
      if (fail) throw new Error('network');
      return 'v1';
    });
    const { result, rerender } = renderHook(
      ({ token }) => useAsyncResource('A', load, token),
      { initialProps: { token: 0 } },
    );
    await settle();
    expect(result.current.state).toEqual({
      status: 'ready',
      data: 'v1',
      stale: false,
    });

    fail = true;
    rerender({ token: 1 });
    await settle();

    expect(result.current.state).toEqual({
      status: 'ready',
      data: 'v1',
      stale: true,
    });
  });

  it('stale이던 데이터는 다음 재조회가 성공하면 새 데이터로 바뀌며 stale이 풀린다', async () => {
    let fail = false;
    let value = 'v1';
    const load = vi.fn(async () => {
      if (fail) throw new Error('network');
      return value;
    });
    const { result, rerender } = renderHook(
      ({ token }) => useAsyncResource('A', load, token),
      { initialProps: { token: 0 } },
    );
    await settle();
    fail = true;
    rerender({ token: 1 });
    await settle();
    expect(result.current.state).toMatchObject({ stale: true });

    fail = false;
    value = 'v2';
    rerender({ token: 2 });
    await settle();

    expect(result.current.state).toEqual({
      status: 'ready',
      data: 'v2',
      stale: false,
    });
  });

  it('refresh()는 불러오는 중으로 돌리지 않고 조용히 다시 받는다. 실패하면 stale, 성공하면 풀린다', async () => {
    let fail = false;
    const load = vi.fn(async () => {
      if (fail) throw new Error('network');
      return 'v1';
    });
    const { result } = renderHook(() => useAsyncResource('A', load));
    await settle();

    fail = true;
    act(() => result.current.refresh());
    expect(result.current.state).toMatchObject({
      status: 'ready',
      stale: false,
    });
    await settle();
    expect(result.current.state).toEqual({
      status: 'ready',
      data: 'v1',
      stale: true,
    });

    fail = false;
    act(() => result.current.refresh());
    expect(result.current.state).toMatchObject({
      status: 'ready',
      stale: true,
    });
    await settle();

    expect(result.current.state).toEqual({
      status: 'ready',
      data: 'v1',
      stale: false,
    });
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('stale인 채 키가 바뀌면 앞 키의 stale을 넘기지 않는다', async () => {
    let fail = false;
    const load = vi.fn(async () => {
      if (fail) throw new Error('network');
      return 'data';
    });
    const { result, rerender } = renderHook(
      ({ key, token }) => useAsyncResource(key, load, token),
      { initialProps: { key: 'A', token: 0 } },
    );
    await settle();
    fail = true;
    rerender({ key: 'A', token: 1 });
    await settle();
    expect(result.current.state).toMatchObject({ stale: true });

    fail = false;
    rerender({ key: 'B', token: 1 });
    expect(result.current.state).toEqual({ status: 'loading' });
    await settle();

    expect(result.current.state).toEqual({
      status: 'ready',
      data: 'data',
      stale: false,
    });
  });

  it('처음 받기에 실패한 뒤 조용한 재조회가 성공하면 데이터를 보인다', async () => {
    let fail = true;
    const load = vi.fn(async () => {
      if (fail) throw new Error('network');
      return 'v1';
    });
    const { result, rerender } = renderHook(
      ({ token }) => useAsyncResource('A', load, token),
      { initialProps: { token: 0 } },
    );
    await settle();
    expect(result.current.state.status).toBe('error');

    fail = false;
    rerender({ token: 1 });
    await settle();

    expect(result.current.state).toEqual({
      status: 'ready',
      data: 'v1',
      stale: false,
    });
  });

  it('load 함수가 새로 만들어져도 키가 같으면 다시 부르지 않는다', async () => {
    const run = vi.fn<(tag: number) => Promise<string>>(async () => 'data');
    const { rerender } = renderHook(
      ({ tag }) => useAsyncResource('A', async () => run(tag)),
      { initialProps: { tag: 1 } },
    );
    await settle();

    rerender({ tag: 2 });
    await settle();

    expect(run).toHaveBeenCalledTimes(1);
  });
});
