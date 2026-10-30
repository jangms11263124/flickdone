// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LoginForm } from './login-form';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('next=%2Fquotes%2FQ-1'),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

const HANDED_EMAIL = 'flickdone:login-email';

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

const emailInput = () =>
  screen.getByRole('textbox', { name: '이메일' }) as HTMLInputElement;

describe('LoginForm', () => {
  it('가입 화면에서 넘겨받은 이메일을 채우고, 한 번 쓴 값은 지운다', () => {
    sessionStorage.setItem(HANDED_EMAIL, 'taken@example.com');
    render(<LoginForm />);

    expect(emailInput().value).toBe('taken@example.com');
    expect(sessionStorage.getItem(HANDED_EMAIL)).toBeNull();
  });

  it('넘겨받은 이메일이 없으면 비워 둔다', () => {
    render(<LoginForm />);
    expect(emailInput().value).toBe('');
  });
});
