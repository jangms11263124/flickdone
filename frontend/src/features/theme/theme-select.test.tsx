// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ThemeSelect } from './theme-select';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('테마 선택', () => {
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
