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

const nav = vi.hoisted(() => ({ search: '' }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

// 시험용 값이다. 실제 계정 비밀번호가 아니다
const TYPED_PASSWORD = 'typed-in-test-1';

afterEach(() => {
  cleanup();
  nav.search = '';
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
  // 이름 · 연락처는 필수 (2차 QA 24)
  fireEvent.change(input('이름'), { target: { value: '김오리' } });
  fireEvent.change(input('연락처'), { target: { value: '01012345678' } });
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

  it('탭 없이 제목을 두고, 약관은 묶음 이름으로 읽히며 이용약관은 보기로 전문을 펼친다 (4차 QA 15번)', () => {
    renderSignup();

    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.getByRole('heading', { name: '회원가입' })).toBeTruthy();
    expect(screen.getByRole('group', { name: '약관 동의' })).toBeTruthy();
    expect(screen.queryByText(/준비 중/)).toBeNull();
    expect(
      screen.getByRole('checkbox', { name: '[필수] 서비스 이용약관' }),
    ).toBeTruthy();

    // '보기' 글자에 고지 이름을 붙여 둔다(화면 읽기 프로그램)
    const view = document.querySelector(
      'summary[aria-label="서비스 이용약관 전문 보기"]',
    ) as HTMLElement;
    expect(view.textContent).toContain('보기');
    const details = view.closest('details');
    expect(details?.open).toBe(false);
    fireEvent.click(view);
    expect(details?.open).toBe(true);
    // 펼친 전문은 상자 안에서 스크롤하고, 키보드로도 내릴 수 있다
    const terms = screen.getByLabelText('서비스 이용약관 전문');
    expect(terms.className).toContain('overflow-y-auto');
    expect(terms.getAttribute('tabindex')).toBe('0');
    expect(terms.textContent).toContain('제1조 (목적)');
    expect(terms.textContent).toContain('제8조 (주문 취소와 환불)');
    expect(screen.getAllByRole('link', { name: '로그인' })).toHaveLength(1);
  });

  it('체크한 필수 약관 동의를 가입 요청에 함께 보낸다 (S15P31D110-206)', async () => {
    const calls = fakeBackend({
      'POST /api/v1/auth/signup': () => apiError(409, 'EMAIL_ALREADY_EXISTS'),
    });
    renderSignup();
    fillAndSubmit();

    await screen.findByText(EMAIL_TAKEN_MESSAGE);
    // 연락처는 칠 때 하이픈을 넣어 그대로 보낸다
    expect(calls[0]?.body).toEqual({
      email: 'buyer@example.com',
      password: TYPED_PASSWORD,
      name: '김오리',
      phone: '010-1234-5678',
      agreements: { termsOfService: true, privacyPolicy: true },
    });
  });

  it('서버가 약관 미동의로 거절하면 체크는 그대로 두고 일반 실패 알림을 보인다 (FE · BE 어긋남)', async () => {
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

    expect((await screen.findByRole('alert')).textContent).toBe(
      '잠시 후 다시 가입해주세요.',
    );
    const checked = (name: string) =>
      (screen.getByRole('checkbox', { name }) as HTMLInputElement).checked;
    expect(checked('[필수] 서비스 이용약관')).toBe(true);
    expect(checked('[필수] 개인정보 수집 · 이용')).toBe(true);
    // 고객이 고칠 일이 아니라 약관 칸 오류로 보이지 않는다
    expect(screen.queryByText(AGREEMENTS_MESSAGE)).toBeNull();
    expect(
      screen
        .getByRole('checkbox', { name: '[필수] 서비스 이용약관' })
        .getAttribute('aria-invalid'),
    ).toBeNull();
  });
});

describe('SignupForm 비밀번호 확인 (4차 QA 14번)', () => {
  it('확인 칸이 위 비밀번호와 다르면 제출 전에 바로 다르다고 알리고, 같아지면 같다고 바꾼다', () => {
    renderSignup();
    fireEvent.change(input('비밀번호'), { target: { value: 'password1' } });

    // 입력하는 중(앞부분이 같음)에는 아직 알리지 않는다
    fireEvent.change(input('비밀번호 확인'), { target: { value: 'pass' } });
    expect(screen.queryByText('비밀번호가 달라요')).toBeNull();

    fireEvent.change(input('비밀번호 확인'), {
      target: { value: 'password2' },
    });
    expect(screen.getByText('비밀번호가 달라요')).toBeTruthy();
    expect(screen.queryByText('비밀번호가 같아요')).toBeNull();

    fireEvent.change(input('비밀번호 확인'), {
      target: { value: 'password1' },
    });
    expect(screen.queryByText('비밀번호가 달라요')).toBeNull();
    expect(screen.getByText('비밀번호가 같아요')).toBeTruthy();
  });
});

describe('SignupForm 안내', () => {
  it('주문하던 견적에서 왔으면 가입하면 그 견적으로 주문할 수 있다고 알리고, 로그인 링크에 돌아갈 곳을 잇는다', () => {
    nav.search = 'next=%2Fquotes%2FQ-1%2Fedit&reason=review';
    renderSignup();
    expect(
      screen.getByText('가입하면 만들던 견적을 그대로 이어서 받을 수 있어요.'),
    ).toBeTruthy();
    expect(
      screen.getByRole('link', { name: '로그인' }).getAttribute('href'),
    ).toBe('/login?next=%2Fquotes%2FQ-1%2Fedit&reason=review');
  });

  it('그냥 들어오면 안내를 두지 않는다', () => {
    renderSignup();
    expect(screen.queryByText(/가입하면 (이|만들던) 견적/)).toBeNull();
  });
});
