// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useInView } from './use-in-view';

type Callback = (entries: { isIntersecting: boolean }[]) => void;
const observers: {
  callback: Callback;
  options?: IntersectionObserverInit;
  disconnect: () => void;
}[] = [];

beforeEach(() => {
  observers.length = 0;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      callback: Callback;
      options?: IntersectionObserverInit;
      constructor(callback: Callback, options?: IntersectionObserverInit) {
        this.callback = callback;
        this.options = options;
        observers.push(this);
      }
      observe() {}
      disconnect = vi.fn();
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Probe({ show = true }: { show?: boolean }) {
  const [ref, seen] = useInView<HTMLDivElement>('0px 0px -120px 0px');
  return (
    <>
      {show && <div ref={ref}>합계</div>}
      <p>{seen ? '보임' : '안 보임'}</p>
    </>
  );
}

describe('useInView', () => {
  it('요소가 화면에 들어오고 나가는 것을 알려 주고, 받은 여백으로 본다', () => {
    render(<Probe />);
    expect(screen.getByText('안 보임')).toBeTruthy();
    expect(observers[0]?.options?.rootMargin).toBe('0px 0px -120px 0px');

    act(() => observers[0]?.callback([{ isIntersecting: true }]));
    expect(screen.getByText('보임')).toBeTruthy();
    act(() => observers[0]?.callback([{ isIntersecting: false }]));
    expect(screen.getByText('안 보임')).toBeTruthy();
  });

  it('요소가 사라지면 안 보인다고 보고 관찰을 멈춘다', () => {
    const { rerender } = render(<Probe />);
    act(() => observers[0]?.callback([{ isIntersecting: true }]));
    expect(screen.getByText('보임')).toBeTruthy();

    rerender(<Probe show={false} />);
    expect(screen.getByText('안 보임')).toBeTruthy();
    expect(observers[0]?.disconnect).toHaveBeenCalled();
  });

  it('IntersectionObserver가 없으면 안 보인다고 본다', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    render(<Probe />);
    expect(screen.getByText('안 보임')).toBeTruthy();
  });
});
