// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useTimePassed } from './use-quote-sheet';

afterEach(() => {
  vi.useRealTimers();
});

describe('useTimePassed', () => {
  it('시각이 지나면 true가 되고, 새 시각을 받으면 다시 false에서 센다', () => {
    vi.useFakeTimers();
    const soon = new Date(Date.now() + 1000).toISOString();
    const later = new Date(Date.now() + 60_000).toISOString();
    const { result, rerender } = renderHook(
      ({ iso }: { iso: string | null }) => useTimePassed(iso),
      { initialProps: { iso: soon } },
    );
    expect(result.current).toBe(false);

    act(() => vi.advanceTimersByTime(1000));
    expect(result.current).toBe(true);

    // 조건 바꾸기로 받은 다음 차수의 새 유효기간
    rerender({ iso: later });
    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(59_000));
    expect(result.current).toBe(true);
  });

  it('시각이 없으면 false', () => {
    const { result } = renderHook(() => useTimePassed(null));
    expect(result.current).toBe(false);
  });
});
