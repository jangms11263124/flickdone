// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  REVALIDATE_MIN_INTERVAL_MS,
  useRevalidateOnFocus,
} from './use-revalidate-on-focus';

let visibility: DocumentVisibilityState = 'visible';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-05T01:00:00Z'));
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility,
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const show = () =>
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });

describe('useRevalidateOnFocus', () => {
  it('처음에는 0이고, 간격이 지난 뒤 탭이 다시 보이면 하나 커진다', () => {
    const { result } = renderHook(() => useRevalidateOnFocus());
    expect(result.current).toBe(0);

    vi.advanceTimersByTime(REVALIDATE_MIN_INTERVAL_MS);
    show();

    expect(result.current).toBe(1);
  });

  it('창이 포커스를 받아도 하나 커진다', () => {
    const { result } = renderHook(() => useRevalidateOnFocus());

    vi.advanceTimersByTime(REVALIDATE_MIN_INTERVAL_MS);
    act(() => {
      globalThis.dispatchEvent(new Event('focus'));
    });

    expect(result.current).toBe(1);
  });

  it('간격 안에 거듭 일어나면 한 번만 알린다', () => {
    const { result } = renderHook(() => useRevalidateOnFocus());
    vi.advanceTimersByTime(REVALIDATE_MIN_INTERVAL_MS);

    show();
    vi.advanceTimersByTime(REVALIDATE_MIN_INTERVAL_MS - 1);
    show();
    act(() => {
      globalThis.dispatchEvent(new Event('focus'));
    });

    expect(result.current).toBe(1);

    vi.advanceTimersByTime(1);
    show();
    expect(result.current).toBe(2);
  });

  it('마운트 직후에는 알리지 않는다(방금 받은 데이터를 또 받지 않는다)', () => {
    const { result } = renderHook(() => useRevalidateOnFocus());

    show();

    expect(result.current).toBe(0);
  });

  it('탭이 숨겨지는 변화에는 알리지 않는다', () => {
    const { result } = renderHook(() => useRevalidateOnFocus());
    vi.advanceTimersByTime(REVALIDATE_MIN_INTERVAL_MS);

    visibility = 'hidden';
    show();

    expect(result.current).toBe(0);
  });

  it('화면을 떠나면 이벤트를 더 듣지 않는다', () => {
    const { result, unmount } = renderHook(() => useRevalidateOnFocus());
    vi.advanceTimersByTime(REVALIDATE_MIN_INTERVAL_MS);
    unmount();

    show();

    expect(result.current).toBe(0);
  });
});
