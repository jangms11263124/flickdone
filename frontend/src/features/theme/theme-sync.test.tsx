// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { hydrateRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThemeSync } from './theme-sync';
import { ThemeSelect } from './theme-select';

const nav = vi.hoisted(() => ({ pathname: '/login' }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));
vi.mock('./theme-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./theme-config')>()),
  THEME_ENABLED: true,
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  nav.pathname = '/login';
});

describe('클라이언트 이동 및 hydration', () => {
  it('루트의 경로 변경을 반영하여 랜딩 왕복 시 저장한 테마를 복원한다', () => {
    window.history.replaceState(null, '', '/login');
    localStorage.setItem('flickdone.theme', 'light');
    const view = render(<ThemeSync />);
    expect(document.documentElement.dataset.theme).toBe('light');
    nav.pathname = '/';
    view.rerender(<ThemeSync />);
    expect(document.documentElement.dataset.theme).toBe('dark');
    nav.pathname = '/quote/new';
    view.rerender(<ThemeSync />);
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('flickdone.theme')).toBe('light');
  });

  it('서버의 기본 선택과 저장된 선택이 달라도 hydration 불일치가 없다', async () => {
    window.history.replaceState(null, '', '/login');
    localStorage.setItem('flickdone.theme', 'light');
    document.documentElement.dataset.theme = 'light';
    const container = document.createElement('div');
    container.innerHTML = renderToString(<ThemeSelect />);
    document.body.append(container);
    const onRecoverableError = vi.fn();
    let root: Root | undefined;
    try {
      await act(async () => {
        root = hydrateRoot(container, <ThemeSelect />, { onRecoverableError });
      });
      expect(onRecoverableError).not.toHaveBeenCalled();
      expect(container.querySelector('select')?.value).toBe('light');
    } finally {
      await act(async () => root?.unmount());
      container.remove();
    }
  });
});
