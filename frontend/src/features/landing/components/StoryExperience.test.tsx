// @vitest-environment jsdom

import { act, cleanup, render, screen, within } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { useSessionStore } from '@/features/auth/stores/session-store';
import { StoryExperience } from './StoryExperience';

vi.mock('next/dynamic', async () => {
  // 실제 장면은 유지하되 동적 로딩이 끝난 뒤 화면을 검사한다.
  const { default: ChamberScene } = await import('./ChamberScene');
  return { default: () => ChamberScene };
});

afterEach(() => {
  cleanup();
  useSessionStore.setState({ status: 'loading', user: null });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('WebGL을 쓸 수 없으면 로딩을 끝내고 대체 안내와 견적 진입을 표시한다', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  class NoopObserver {
    observe() {
      // 시험용 no-op: 관찰 결과를 쓰지 않는다
    }
    disconnect() {
      // 시험용 no-op: 해제할 관찰이 없다
    }
  }
  vi.stubGlobal('IntersectionObserver', NoopObserver);
  vi.stubGlobal('ResizeObserver', NoopObserver);
  const { container } = render(
    <Suspense fallback={null}>
      <StoryExperience />
    </Suspense>,
  );

  const notice = await screen.findByRole('status');
  expect(notice.textContent).toBe(
    '이 브라우저에서는 3D 장면을 표시할 수 없습니다.',
  );
  expect(screen.queryByText('장면을 준비하고 있습니다')).toBeNull();
  expect(screen.queryByRole('button', { name: '다시 불러오기' })).toBeNull();
  expect(container.querySelector('canvas')).toBeNull();
  expect(
    screen
      .getAllByRole('link', { name: '견적 시작하기' })
      .every((link) => link.getAttribute('href') === '/quote/new'),
  ).toBe(true);
});

function renderLanding() {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  class NoopObserver {
    observe() {
      // 시험용 no-op: 관찰 결과를 쓰지 않는다
    }
    disconnect() {
      // 시험용 no-op: 해제할 관찰이 없다
    }
  }
  vi.stubGlobal('IntersectionObserver', NoopObserver);
  vi.stubGlobal('ResizeObserver', NoopObserver);
  return render(
    <Suspense fallback={null}>
      <StoryExperience />
    </Suspense>,
  );
}

it('로그인 상태가 바뀌어도 헤더의 로고와 견적 진입을 유지하고 로그인만 숨긴다', () => {
  useSessionStore.setState({ status: 'loading', user: null });
  renderLanding();
  const expectHeaderWithoutLogin = () => {
    const header = within(screen.getByRole('banner'));
    expect(
      header.getByRole('link', { name: 'flickdone 홈' }).getAttribute('href'),
    ).toBe('#top');
    const menu = within(header.getByRole('navigation', { name: '주 메뉴' }));
    expect(
      menu.getByRole('link', { name: '견적 시작하기' }).getAttribute('href'),
    ).toBe('/quote/new');
    expect(screen.queryByRole('link', { name: '로그인' })).toBeNull();
  };
  expectHeaderWithoutLogin();

  act(() => useSessionStore.setState({ status: 'guest', user: null }));
  expectHeaderWithoutLogin();

  act(() =>
    useSessionStore.setState({
      status: 'authenticated',
      user: {
        publicId: 'usr_1',
        email: 'customer@example.com',
        role: 'CUSTOMER',
        name: null,
        phone: null,
      },
    }),
  );
  expectHeaderWithoutLogin();

  act(() => useSessionStore.setState({ status: 'guest', user: null }));
  expectHeaderWithoutLogin();
});

// 여정 높이 6500px · 무대 1000px로 두면 장면 위치는 0 · 1375 · 2475 · 3630 · 4565 · 5500(06)이다
function mockJourneyLayout() {
  let y = 0;
  const original = Object.getOwnPropertyDescriptor(globalThis, 'scrollY');
  Object.defineProperty(globalThis, 'scrollY', {
    configurable: true,
    get: () => y,
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(
    function (this: HTMLElement) {
      if (this.id === 'journey') return 6500;
      if (this.parentElement?.id === 'journey') return 1000;
      return 0;
    },
  );
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: Element) {
      const top = this.id === 'journey' ? -y : 0;
      return DOMRect.fromRect({ x: 0, y: top, width: 0, height: 0 });
    },
  );
  const scrollTo = vi.fn((options: ScrollToOptions) => {
    y = options.top ?? y;
  });
  vi.stubGlobal('scrollTo', scrollTo);
  return {
    scrollTo,
    // 브라우저가 스크롤한 것처럼 위치를 바꾸고 scroll 이벤트를 보낸다
    scrollBy(to: number) {
      y = to;
      act(() => {
        globalThis.dispatchEvent(new Event('scroll'));
      });
    },
    setY(to: number) {
      y = to;
    },
    restore() {
      if (original) Object.defineProperty(globalThis, 'scrollY', original);
    },
  };
}

function touchStart(clientY: number) {
  const event = new Event('touchstart');
  Object.defineProperty(event, 'touches', { value: [{ clientY }] });
  act(() => {
    globalThis.dispatchEvent(event);
  });
}

function setupWheelJourney(start = 0, reducedMotion = false) {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: reducedMotion }));
  let now = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  let frameId = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++frameId, callback);
    return frameId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(
    10000,
  );
  const layout = mockJourneyLayout();
  const view = renderLanding();
  layout.setY(start);
  return {
    ...layout,
    unmount: view.unmount,
    wheel(deltaY: number, elapsed = 50) {
      now += elapsed;
      const event = new WheelEvent('wheel', { deltaY, cancelable: true });
      act(() => {
        globalThis.dispatchEvent(event);
      });
      return event;
    },
    advance(ms: number) {
      const positions: number[] = [];
      for (let elapsed = 0; elapsed < ms; elapsed += 16) {
        now += 16;
        const callbacks = [...frames.values()];
        frames.clear();
        act(() => callbacks.forEach((callback) => callback(now)));
        positions.push(window.scrollY);
      }
      return positions;
    },
  };
}

it('휠 한 번은 한 장면에 멈추고 줄어드는 관성으로 더 넘어가지 않는다', () => {
  const journey = setupWheelJourney();
  try {
    journey.wheel(120);
    for (const delta of [100, 80, 60, 40, 20]) journey.wheel(delta);
    journey.advance(2000);
    expect(window.scrollY).toBe(1375);
    const calls = journey.scrollTo.mock.calls.length;
    journey.advance(1000);
    expect(journey.scrollTo).toHaveBeenCalledTimes(calls);
  } finally {
    journey.restore();
  }
});

it('계속 굴리면 도착 전에 목적지를 늘려 첫 장면 경계에서도 속도를 유지한다', () => {
  const journey = setupWheelJourney();
  try {
    journey.wheel(120);
    journey.advance(160);
    expect(window.scrollY).toBeLessThan(1375);
    journey.wheel(120);
    const positions = journey.advance(800);
    const crossing = positions.findIndex((position) => position > 1375);
    expect(crossing).toBeGreaterThan(0);
    // 도착했다 재출발하는 방식이면 이 경계에서 프레임 이동량이 0으로 내려간다.
    expect(positions[crossing] - positions[crossing - 1]).toBeGreaterThan(20);
    journey.advance(2000);
    expect(window.scrollY).toBe(2475);
  } finally {
    journey.restore();
  }
});

it('짧게 여러 번 굴려도 현재 위치보다 두 장면 이상 앞서 예약하지 않는다', () => {
  const journey = setupWheelJourney();
  try {
    for (let i = 0; i < 10; i++) journey.wheel(120);
    journey.advance(2500);
    expect(window.scrollY).toBe(2475);
  } finally {
    journey.restore();
  }
});

it('이동 중 방향을 바꾸면 도착을 기다리지 않고 반대 장면으로 돌아간다', () => {
  const journey = setupWheelJourney(1375);
  try {
    journey.wheel(120);
    journey.advance(160);
    journey.wheel(120);
    journey.wheel(-120);
    journey.advance(2000);
    expect(window.scrollY).toBe(1375);
  } finally {
    journey.restore();
  }
});

it('마지막 장면으로 한 번 굴린 뒤 남은 관성만 있으면 06에서 멈춘다', () => {
  const journey = setupWheelJourney(4565);
  try {
    journey.wheel(120);
    for (const delta of [100, 80, 60, 40, 20]) journey.wheel(delta);
    journey.advance(2000);
    expect(window.scrollY).toBe(5500);
  } finally {
    journey.restore();
  }
});

it('06을 향해 계속 굴리면 도착을 기다리지 않고 아래 안내로 속도를 이어간다', () => {
  const journey = setupWheelJourney(4565);
  try {
    journey.wheel(120);
    const positions: number[] = [];
    for (let i = 0; i < 15; i++) {
      positions.push(...journey.advance(80));
      journey.wheel(120);
    }
    const crossing = positions.findIndex((position) => position > 5500);
    expect(crossing).toBeGreaterThan(0);
    expect(positions[crossing] - positions[crossing - 1]).toBeGreaterThan(15);
    journey.advance(2000);
    expect(window.scrollY).toBeGreaterThan(5500);
    const calls = journey.scrollTo.mock.calls.length;
    // 안내 안에서 애니메이션이 끝난 뒤에는 브라우저의 일반 스크롤에 맡긴다.
    expect(journey.wheel(120, 500).defaultPrevented).toBe(false);
    journey.advance(1000);
    expect(journey.scrollTo).toHaveBeenCalledTimes(calls);
  } finally {
    journey.restore();
  }
});

it('아래 안내로 이동 중 방향을 바꾸면 06에 멈추고 05로 밀려 올라가지 않는다', () => {
  const journey = setupWheelJourney(4565);
  try {
    journey.wheel(120);
    journey.wheel(120);
    journey.advance(1200);
    expect(window.scrollY).toBeGreaterThan(5500);
    journey.wheel(-600);
    journey.advance(2000);
    expect(window.scrollY).toBe(5500);
  } finally {
    journey.restore();
  }
});

it('아래 안내 이동은 문서 끝에서 멈추고 애니메이션을 종료한다', () => {
  const journey = setupWheelJourney(4565);
  try {
    journey.wheel(120);
    journey.wheel(10000);
    journey.advance(3500);
    expect(window.scrollY).toBe(10000 - window.innerHeight);
    const calls = journey.scrollTo.mock.calls.length;
    journey.advance(1000);
    expect(journey.scrollTo).toHaveBeenCalledTimes(calls);
  } finally {
    journey.restore();
  }
});

it('화면을 떠나면 진행 중인 애니메이션을 정리한다', () => {
  const journey = setupWheelJourney();
  try {
    journey.wheel(120);
    journey.wheel(120);
    journey.advance(160);
    const calls = journey.scrollTo.mock.calls.length;
    journey.unmount();
    journey.advance(2000);
    expect(journey.scrollTo).toHaveBeenCalledTimes(calls);
  } finally {
    journey.restore();
  }
});

it('줄인 동작 설정에서는 애니메이션 없이 한 단계씩 이동한다', () => {
  const journey = setupWheelJourney(0, true);
  try {
    journey.wheel(120);
    expect(window.scrollY).toBe(1375);
    journey.wheel(120);
    expect(window.scrollY).toBe(2475);
    journey.advance(2000);
    expect(journey.scrollTo).toHaveBeenCalledTimes(2);
  } finally {
    journey.restore();
  }
});

it('로고나 장면 메뉴를 누르면 진행 중인 휠 애니메이션이 새 이동을 방해하지 않는다', () => {
  const journey = setupWheelJourney();
  try {
    journey.wheel(120);
    journey.advance(160);
    act(() => globalThis.dispatchEvent(new Event('pointerdown')));
    journey.setY(0);
    journey.advance(2000);
    expect(window.scrollY).toBe(0);
  } finally {
    journey.restore();
  }
});

it('아래 안내에서 위로 길게 스와이프하면 여정에 들어오는 순간 06에서 멈춘다', () => {
  const layout = mockJourneyLayout();
  try {
    renderLanding();
    layout.setY(6200);
    touchStart(400);
    // 손가락(과 관성)이 06을 지나 05 쪽으로 넘어가도 06으로 되돌린다
    layout.scrollBy(5000);
    expect(layout.scrollTo).toHaveBeenLastCalledWith({
      top: 5500,
      behavior: 'instant',
    });
    layout.scrollTo.mockClear();
    layout.scrollBy(4800);
    expect(layout.scrollTo).toHaveBeenLastCalledWith({
      top: 5500,
      behavior: 'instant',
    });
  } finally {
    layout.restore();
  }
});

it('여정 안(06)에서 시작한 스와이프는 06에 붙잡지 않는다', () => {
  const layout = mockJourneyLayout();
  try {
    renderLanding();
    layout.setY(5500);
    touchStart(400);
    layout.scrollBy(5000);
    expect(layout.scrollTo).not.toHaveBeenCalledWith({
      top: 5500,
      behavior: 'instant',
    });
  } finally {
    layout.restore();
  }
});
