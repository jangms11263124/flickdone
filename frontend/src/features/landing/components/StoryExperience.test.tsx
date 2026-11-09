// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { lazy, Suspense } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { StoryExperience } from './StoryExperience';

vi.mock('next/dynamic', () => ({
  default: () => lazy(() => import('./ChamberScene')),
}));

afterEach(() => {
  cleanup();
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
