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

  it('고객 재설정은 큰 화면 왼쪽에 바꾸는 순서를 두고, 로그인으로 돌아가는 길은 고객 로그인이다', () => {
    nav.search = '';
    render(<PasswordReset />);

    expect(screen.getByText('메일로 새 비밀번호를 정해요')).toBeTruthy();
    expect(
      screen
        .getByRole('link', { name: '로그인으로 돌아가기' })
        .getAttribute('href'),
    ).toBe('/login');
  });

  it('관리자 쪽 재설정은 소개 없이 카드만 두고, 로그인으로 돌아가는 길은 관리자 로그인이다', () => {
    nav.search = '';
    render(<PasswordReset audience="backoffice" />);

    expect(screen.getByRole('heading', { name: '비밀번호 찾기' })).toBeTruthy();
    expect(screen.queryByText('메일로 새 비밀번호를 정해요')).toBeNull();
    expect(
      screen
        .getByRole('link', { name: '로그인으로 돌아가기' })
        .getAttribute('href'),
    ).toBe('/backoffice/login');
  });

  it('관리자 쪽 메일 링크로 오면 새 비밀번호를 받고, 돌아가는 길은 관리자 로그인이다', () => {
    nav.search = 'token=mail-token';
    render(<PasswordReset audience="backoffice" />);

    expect(
      screen.getByRole('heading', { name: '새 비밀번호를 정해주세요' }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole('link', { name: '로그인으로 돌아가기' })
        .getAttribute('href'),
    ).toBe('/backoffice/login');
  });
});
