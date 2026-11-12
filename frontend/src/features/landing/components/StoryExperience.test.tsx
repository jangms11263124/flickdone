// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { lazy, Suspense } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { useSessionStore } from '@/features/auth/stores/session-store';
import { StoryExperience } from './StoryExperience';

vi.mock('next/dynamic', () => ({
  default: () => lazy(() => import('./ChamberScene')),
}));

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

it('비회원이면 머리글에 로그인을 보인다', () => {
  useSessionStore.setState({ status: 'guest', user: null });
  renderLanding();
  expect(
    screen.getByRole('link', { name: '로그인' }).getAttribute('href'),
  ).toBe('/login');
});

it('로그인했거나 확인 중이면 머리글에 로그인을 두지 않는다', () => {
  useSessionStore.setState({
    status: 'authenticated',
    user: {
      publicId: 'usr_1',
      email: 'customer@example.com',
      role: 'CUSTOMER',
      name: null,
      phone: null,
    },
  });
  const { unmount } = renderLanding();
  expect(screen.queryByRole('link', { name: '로그인' })).toBeNull();
  unmount();
  useSessionStore.setState({ status: 'loading', user: null });
  renderLanding();
  expect(screen.queryByRole('link', { name: '로그인' })).toBeNull();
});
