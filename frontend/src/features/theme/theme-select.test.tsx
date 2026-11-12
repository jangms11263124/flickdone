// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThemeSelect } from './theme-select';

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

describe('테마 선택', () => {
  it('공개 스위치가 꺼져 있으면 선택 UI를 렌더링하지 않는다', () => {
    flags.enabled = false;
    const { container } = render(<ThemeSelect />);
    expect(container.innerHTML).toBe('');
  });
  it('레이블이 연결된 기본 선택창에 세 옵션을 제공하고 즉시 적용한다', () => {
    window.history.replaceState(null, '', '/login');
    render(<ThemeSelect />);
    const select = screen.getByRole('combobox', { name: '화면 테마' });
    expect(
      screen.getAllByRole('option').map((option) => option.textContent),
    ).toEqual(['라이트', '다크', '시스템 설정대로']);
    fireEvent.change(select, { target: { value: 'light' } });
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('flickdone.theme')).toBe('light');
  });
});
