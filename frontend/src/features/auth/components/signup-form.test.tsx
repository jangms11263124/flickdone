// @vitest-environment jsdom
import { Activity } from 'react';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';
import { EMAIL_TAKEN_MESSAGE } from '../utils/auth-error-message';
import { AGREEMENTS_MESSAGE } from '../utils/auth-validation';
import { useSessionStore } from '../stores/session-store';
import { SignupForm } from './signup-form';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

// 시험용 값이다. 실제 계정 비밀번호가 아니다
const TYPED_PASSWORD = 'typed-in-test-1';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useSessionStore.setState({ status: 'loading', user: null });
});

// 숨은 화면의 입력은 역할로 찾을 수 없어 라벨로 찾는다
const input = (label: string) =>
  screen.getByLabelText(label) as HTMLInputElement;

/** Next가 다른 화면으로 옮기며 지난 화면을 숨기듯(cacheComponents) Activity로 감싼다 */
function renderSignup() {
  const view = render(
    <Activity mode="visible">
      <SignupForm />
    </Activity>,
  );
  const hide = () =>
    view.rerender(
      <Activity mode="hidden">
        <SignupForm />
      </Activity>,
    );
  return { hide };
}

function fillAndSubmit() {
  fireEvent.change(input('이메일'), {
    target: { value: 'buyer@example.com' },
  });
  fireEvent.change(input('비밀번호'), { target: { value: TYPED_PASSWORD } });
  fireEvent.change(input('비밀번호 확인'), {
    target: { value: TYPED_PASSWORD },
  });
  fireEvent.click(screen.getByRole('checkbox', { name: '모두 동의' }));
  fireEvent.click(screen.getByRole('button', { name: '가입하기' }));
}

describe('SignupForm', () => {
  it('가입에 성공하면 다른 화면으로 옮기기 전에 비밀번호 두 칸을 비운다', async () => {
    fakeBackend({
      'POST /api/v1/auth/signup': () =>
        json(201, { accessToken: 'token', expiresIn: 900 }),
      'GET /api/v1/me': () =>
        json(200, {
          publicId: 'usr_1',
          email: 'buyer@example.com',
          role: 'CUSTOMER',
          name: null,
          phone: null,
        }),
    });
    const { hide } = renderSignup();
    fillAndSubmit();
    // 아직 이 화면이 보이는 동안(옮기기 전)
    await waitFor(() => expect(input('비밀번호').value).toBe(''));
    expect(input('비밀번호 확인').value).toBe('');
    expect(useSessionStore.getState().status).toBe('authenticated');

    // Next가 옮기며 이 화면을 숨긴 뒤에도 비어 있고, 이메일은 남는다
    hide();
    expect(input('비밀번호').value).toBe('');
    expect(input('비밀번호 확인').value).toBe('');
    expect(input('이메일').value).toBe('buyer@example.com');
  });

  it('가입하지 않고 다른 화면으로 옮기면 숨을 때 비밀번호 두 칸만 비운다', () => {
    const { hide } = renderSignup();
    fireEvent.change(input('이메일'), {
      target: { value: 'buyer@example.com' },
    });
    fireEvent.change(input('비밀번호'), { target: { value: TYPED_PASSWORD } });
    fireEvent.change(input('비밀번호 확인'), {
      target: { value: TYPED_PASSWORD },
    });

    hide();

    expect(input('비밀번호').value).toBe('');
    expect(input('비밀번호 확인').value).toBe('');
    expect(input('이메일').value).toBe('buyer@example.com');
  });

  it('가입에 실패해 이 화면에 머물면 비밀번호를 그대로 둔다', async () => {
    fakeBackend({
      'POST /api/v1/auth/signup': () => apiError(409, 'EMAIL_ALREADY_EXISTS'),
    });
    renderSignup();
    fillAndSubmit();

    expect(await screen.findByText(EMAIL_TAKEN_MESSAGE)).toBeTruthy();
    expect(input('비밀번호').value).toBe(TYPED_PASSWORD);
    expect(input('비밀번호 확인').value).toBe(TYPED_PASSWORD);
  });

  it('체크한 필수 약관 동의를 가입 요청에 함께 보낸다 (S15P31D110-206)', async () => {
    const calls = fakeBackend({
      'POST /api/v1/auth/signup': () => apiError(409, 'EMAIL_ALREADY_EXISTS'),
    });
    renderSignup();
    fillAndSubmit();

    await screen.findByText(EMAIL_TAKEN_MESSAGE);
    expect(calls[0]?.body).toEqual({
      email: 'buyer@example.com',
      password: TYPED_PASSWORD,
      agreements: { termsOfService: true, privacyPolicy: true },
    });
  });

  it('서버가 약관 미동의로 거절하면 체크를 풀고 약관 동의 칸 오류로 보이며 첫 항목으로 포커스를 옮긴다', async () => {
    fakeBackend({
      'POST /api/v1/auth/signup': () =>
        json(400, {
          error: {
            code: 'VALIDATION_FAILED',
            message: '',
            details: {
              fields: [{ path: 'agreements.privacyPolicy', reason: 'Invalid' }],
            },
          },
        }),
    });
    renderSignup();
    fillAndSubmit();

    const message = await screen.findByText(AGREEMENTS_MESSAGE);
    const terms = screen.getByRole('checkbox', {
      name: '[필수] 서비스 이용약관',
    });
    const checked = (name: string) =>
      (screen.getByRole('checkbox', { name }) as HTMLInputElement).checked;
    expect(terms.getAttribute('aria-invalid')).toBe('true');
    expect(terms.getAttribute('aria-describedby')).toBe(message.id);
    expect(document.activeElement).toBe(terms);
    // 체크한 채로 "동의해주세요"가 보이지 않게 다시 체크하도록 푼다
    expect(checked('모두 동의')).toBe(false);
    expect(checked('[필수] 서비스 이용약관')).toBe(false);
    expect(checked('[필수] 개인정보 수집 · 이용')).toBe(false);
    // 제출 버튼 위 알림으로 겹쳐 보이지 않는다
    expect(screen.queryByRole('alert')).toBeNull();

    // 체크를 고치면 지난 오류는 지운다
    fireEvent.click(terms);
    expect(screen.queryByText(AGREEMENTS_MESSAGE)).toBeNull();
  });
});
