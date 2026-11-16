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
});

it('WebGL을 쓸 수 없으면 로딩을 끝내고 대체 안내와 견적 진입을 표시한다', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  class NoopObserver {
    observe() {}
    disconnect() {}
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
    observe() {}
    disconnect() {}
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
  const original = Object.getOwnPropertyDescriptor(window, 'scrollY');
  Object.defineProperty(window, 'scrollY', {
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
        window.dispatchEvent(new Event('scroll'));
      });
    },
    setY(to: number) {
      y = to;
    },
    restore() {
      if (original) Object.defineProperty(window, 'scrollY', original);
    },
  };
}

function touchStart(clientY: number) {
  const event = new Event('touchstart');
  Object.defineProperty(event, 'touches', { value: [{ clientY }] });
  act(() => {
    window.dispatchEvent(event);
  });
}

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
