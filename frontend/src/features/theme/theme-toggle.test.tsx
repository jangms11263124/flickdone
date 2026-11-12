// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThemeToggle } from './theme-toggle';

const flags = vi.hoisted(() => ({ enabled: true }));
vi.mock('./theme-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./theme-config')>()),
  get THEME_ENABLED() {
    return flags.enabled;
  },
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  flags.enabled = true;
});

describe('머리글 테마 스위치', () => {
  it('공개 스위치가 꺼져 있으면 그리지 않는다', () => {
    flags.enabled = false;
    const { container } = render(<ThemeToggle />);
    expect(container.innerHTML).toBe('');
  });

  it('누를 때마다 반대 테마로 바꾸고 저장하며, 다크인지 스위치 상태로 알린다', () => {
    window.history.replaceState(null, '', '/quote/new');
    render(<ThemeToggle />);
    const toggle = screen.getByRole('switch', { name: '다크 모드' });
    // jsdom에는 시스템 다크 설정이 없어 라이트에서 시작한다
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(toggle);
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('flickdone.theme')).toBe('dark');
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(toggle);
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('flickdone.theme')).toBe('light');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
  });
});
