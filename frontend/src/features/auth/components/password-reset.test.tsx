// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PasswordReset } from './password-reset';

const nav = vi.hoisted(() => ({ search: '', replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
  useRouter: () => ({ replace: nav.replace }),
}));

afterEach(cleanup);

describe('PasswordReset', () => {
  it('메일 링크의 token이 있으면 새 비밀번호를 받는다', () => {
    nav.search = 'token=mail-token';
    render(<PasswordReset />);

    expect(
      screen.getByRole('heading', { name: '새 비밀번호를 정해주세요' }),
    ).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: '이메일' })).toBeNull();
  });

  it.each(['', 'token='])(
    'token이 없거나 비었으면(%j) 재설정 메일을 요청한다',
    (search) => {
      nav.search = search;
      render(<PasswordReset />);

      expect(
        screen.getByRole('heading', { name: '비밀번호 찾기' }),
      ).toBeTruthy();
      expect(screen.getByRole('textbox', { name: '이메일' })).toBeTruthy();
    },
  );
});
