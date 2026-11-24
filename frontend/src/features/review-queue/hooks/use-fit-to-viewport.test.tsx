// @vitest-environment jsdom
import { act, useRef } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFitToViewport } from './use-fit-to-viewport';

function Panel() {
  const ref = useRef<HTMLElement>(null);
  useFitToViewport(ref);
  // sticky top(24px)이 화면 위·아래 여백이다
  return <section ref={ref} data-testid="panel" style={{ top: '24px' }} />;
}

const layout = { top: 200, innerHeight: 800 };
const panel = () => screen.getByTestId('panel');
let change: (() => void) | null = null;
let resize: (() => void) | null = null;

function stubMedia(matches: boolean) {
  const media = {
    matches,
    addEventListener: vi.fn((_: string, listener: () => void) => {
      change = listener;
    }),
    removeEventListener: vi.fn(),
  };
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => media),
  );
  return media;
}

beforeEach(() => {
  layout.top = 200;
  layout.innerHeight = 800;
  change = null;
  resize = null;
  Object.defineProperty(globalThis, 'innerHeight', {
    configurable: true,
    get: () => layout.innerHeight,
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ top: layout.top }) as DOMRect,
  );
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {
        // 시험용 no-op: 크기 변화는 resize 콜백을 직접 불러 흉내 낸다
      }
      disconnect() {
        // 시험용 no-op: 관찰 중인 대상이 없어 정리할 것이 없다
      }
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useFitToViewport', () => {
  it('스크롤 전에는 패널 아래 끝이 화면 아래 여백 안에 오도록 높이를 정한다', () => {
    stubMedia(true);
    render(<Panel />);
    // 800 - 200(패널 위 거리) - 24(아래 여백)
    expect(panel().style.maxHeight).toBe('576px');
  });

  it('스크롤해 위에 붙으면 화면 높이를 다 쓴다', () => {
    stubMedia(true);
    render(<Panel />);
    layout.top = 24;
    act(() => {
      globalThis.dispatchEvent(new Event('scroll'));
    });
    expect(panel().style.maxHeight).toBe('752px');
    // 위로 더 올라가도(음수 등) sticky top보다 작아지지 않는다
    layout.top = -50;
    act(() => {
      globalThis.dispatchEvent(new Event('scroll'));
    });
    expect(panel().style.maxHeight).toBe('752px');
  });

  it('창 크기·문서 크기가 바뀌면 다시 맞춘다', () => {
    stubMedia(true);
    render(<Panel />);
    layout.innerHeight = 1000;
    act(() => {
      globalThis.dispatchEvent(new Event('resize'));
    });
    expect(panel().style.maxHeight).toBe('776px');
    // 글꼴·목록이 늦게 채워져 패널 위치가 밀린 경우
    layout.top = 230;
    act(() => resize?.());
    expect(panel().style.maxHeight).toBe('746px');
  });

  it('너무 낮은 화면에서도 읽을 수 있는 최소 높이를 지킨다', () => {
    stubMedia(true);
    layout.innerHeight = 300;
    render(<Panel />);
    expect(panel().style.maxHeight).toBe('240px');
  });

  it('쌓이는 화면(조건 밖)에서는 높이를 정하지 않고, 조건이 바뀌면 따라간다', () => {
    const media = stubMedia(false);
    render(<Panel />);
    expect(panel().style.maxHeight).toBe('');
    media.matches = true;
    act(() => change?.());
    expect(panel().style.maxHeight).toBe('576px');
    media.matches = false;
    act(() => change?.());
    expect(panel().style.maxHeight).toBe('');
  });

  it('화면을 떠나면 정한 높이와 이벤트를 정리한다', () => {
    const media = stubMedia(true);
    const remove = vi.spyOn(globalThis, 'removeEventListener');
    const view = render(<Panel />);
    const element = panel();
    expect(element.style.maxHeight).toBe('576px');
    view.unmount();
    expect(element.style.maxHeight).toBe('');
    expect(remove).toHaveBeenCalledWith('scroll', expect.any(Function));
    expect(remove).toHaveBeenCalledWith('resize', expect.any(Function));
    expect(media.removeEventListener).toHaveBeenCalled();
  });

  it('matchMedia가 없으면 아무것도 하지 않는다', () => {
    vi.stubGlobal('matchMedia', undefined);
    render(<Panel />);
    expect(panel().style.maxHeight).toBe('');
  });
});
