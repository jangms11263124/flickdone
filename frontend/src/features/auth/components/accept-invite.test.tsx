// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AcceptInvite } from './accept-invite';

const nav = vi.hoisted(() => ({ search: '', replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
  useRouter: () => ({ replace: nav.replace }),
}));

afterEach(cleanup);

describe('AcceptInvite', () => {
  it('메일 링크의 token이 있으면 비밀번호를 받는다', () => {
    nav.search = 'token=mail-token';
    render(<AcceptInvite />);

    expect(screen.getByRole('heading', { name: '비밀번호 설정' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '계정 활성화' })).toBeTruthy();
  });

  it.each(['', 'token='])(
    'token이 없거나 비었으면(%j) 폼 없이 링크를 쓸 수 없다고 안내한다',
    (search) => {
      nav.search = search;
      render(<AcceptInvite />);

      expect(
        screen.getByRole('heading', { name: '초대 링크를 쓸 수 없어요' }),
      ).toBeTruthy();
      expect(
        screen.getByRole('link', { name: '로그인하기' }).getAttribute('href'),
      ).toBe('/backoffice/login');
      expect(screen.queryByRole('button', { name: '계정 활성화' })).toBeNull();
    },
  );
});
