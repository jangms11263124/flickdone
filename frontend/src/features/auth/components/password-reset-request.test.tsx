// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';
import { RESET_RATE_LIMITED_MESSAGE } from '../utils/auth-error-message';
import { PasswordResetRequest } from './password-reset-request';

const RESET = 'POST /api/v1/auth/password-reset';
// 서버는 이메일이 있든 없든 본문 없는 202를 준다
const accepted = () => new Response(null, { status: 202 });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const emailInput = () =>
  screen.getByRole('textbox', { name: '이메일' }) as HTMLInputElement;
const typeEmail = (value: string) =>
  fireEvent.change(emailInput(), { target: { value } });
const submit = () =>
  fireEvent.click(screen.getByRole('button', { name: '재설정 링크 받기' }));
const sentTitle = () =>
  screen.findByRole('heading', { name: '메일함을 확인해주세요' });

describe('PasswordResetRequest', () => {
  it('이메일을 넣으면 앞뒤 공백 없이 메일을 요청하고, 같은 안내로 바꿔 제목으로 포커스한다', async () => {
    const calls = fakeBackend({ [RESET]: accepted });
    render(<PasswordResetRequest />);

    typeEmail(' kim@example.com ');
    submit();

    const title = await sentTitle();
    expect(document.activeElement).toBe(title);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toEqual({ email: 'kim@example.com' });
    expect(calls[0]?.headers.get('X-Requested-With')).toBe('XMLHttpRequest');
    expect(screen.getByText('kim@example.com')).toBeTruthy();
    expect(document.body.textContent).toContain(
      '가입한 이메일이면 비밀번호를 바꿀 수 있는 링크를 보내드렸어요.',
    );
    expect(screen.queryByRole('textbox', { name: '이메일' })).toBeNull();
    // 첫 요청이 끝나 막 나타난 '다시 받기' · '고치기'가 보내는 중으로 잠기지 않는다
    const again = screen.getByRole('button', { name: '다시 받기' });
    expect(again.getAttribute('aria-busy')).toBeNull();
    expect(
      screen
        .getByRole('button', { name: '이메일 고치기' })
        .hasAttribute('disabled'),
    ).toBe(false);
  });

  it('비었거나 형식이 틀리면 요청하지 않고 이메일 칸에 오류를 붙여 포커스한다', () => {
    const calls = fakeBackend({ [RESET]: accepted });
    render(<PasswordResetRequest />);

    submit();
    expect(emailInput().getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(emailInput());
    expect(screen.getByText('이메일을 입력해주세요.')).toBeTruthy();

    typeEmail('kim@example');
    submit();
    expect(
      screen.getByText('이메일 주소를 정확하게 입력해주세요.'),
    ).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it('호출 제한(429)이면 폼을 두고 잠시 후 다시 시도 안내', async () => {
    fakeBackend({ [RESET]: () => apiError(429, 'RATE_LIMITED') });
    render(<PasswordResetRequest />);

    typeEmail('kim@example.com');
    submit();

    expect((await screen.findByRole('alert')).textContent).toBe(
      RESET_RATE_LIMITED_MESSAGE,
    );
    expect(emailInput().value).toBe('kim@example.com');
  });

  it('서버가 이메일을 거절하면(탈퇴 계정용 주소) 이메일 칸 오류', async () => {
    fakeBackend({
      [RESET]: () =>
        json(400, {
          error: {
            code: 'VALIDATION_FAILED',
            message: '',
            details: { fields: [{ path: 'email', reason: 'x' }] },
          },
        }),
    });
    render(<PasswordResetRequest />);

    typeEmail('a@withdrawn.invalid');
    submit();

    await waitFor(() => expect(document.activeElement).toBe(emailInput()));
    expect(emailInput().getAttribute('aria-invalid')).toBe('true');
  });

  it('안내에서 다시 받으면 같은 주소로 한 번 더 요청하고 다시 보냈다고 알린다', async () => {
    const calls = fakeBackend({ [RESET]: accepted });
    render(<PasswordResetRequest />);
    typeEmail('kim@example.com');
    submit();
    await sentTitle();

    fireEvent.click(screen.getByRole('button', { name: '다시 받기' }));

    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe(
        '메일을 다시 보냈어요.',
      ),
    );
    expect(calls.map((call) => call.body)).toEqual([
      { email: 'kim@example.com' },
      { email: 'kim@example.com' },
    ]);
  });

  it('주소를 고치면 입력한 이메일이 든 폼으로 돌아가 이메일 칸으로 포커스한다', async () => {
    fakeBackend({ [RESET]: accepted });
    render(<PasswordResetRequest />);
    typeEmail('kim@exmaple.com');
    submit();
    await sentTitle();

    fireEvent.click(screen.getByRole('button', { name: '이메일 고치기' }));

    expect(emailInput().value).toBe('kim@exmaple.com');
    expect(document.activeElement).toBe(emailInput());
  });
});
