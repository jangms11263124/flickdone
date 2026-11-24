// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError, fakeBackend } from '@/lib/api/test-backend';
import { fillNewPassword } from './new-password-form.fixtures';
import { PasswordReset } from './password-reset';

// useSearchParams는 지금 주소를 읽는다. Next처럼 주소를 바꾼 뒤 다시 그리면(rerender) 바뀐 주소를 본다
const nav = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(globalThis.location.search),
  useRouter: () => ({ replace: nav.replace }),
}));

const KEPT = 'flickdone:link-token:password-reset';

/** 메일 링크 · 주소창으로 이 주소를 연다 */
function visit(path: string) {
  globalThis.history.replaceState(null, '', path);
}

/** 이 문서를 연 방식과 그때 주소(브라우저의 navigation 항목). 주지 않으면 시험 환경 그대로(항목 없음 → 새로고침 아님) */
function openedBy(type: 'reload' | 'navigate', path: string) {
  vi.spyOn(performance, 'getEntriesByType').mockReturnValue([
    { type, name: new URL(path, globalThis.location.href).href },
  ] as unknown as PerformanceEntryList);
}

const changeHeading = () =>
  screen.queryByRole('heading', { name: '새 비밀번호를 정해주세요' });
const requestHeading = () =>
  screen.queryByRole('heading', { name: '비밀번호 찾기' });

afterEach(async () => {
  cleanup();
  // 화면을 떠나며 예약한 잊기(다음 차례)가 돌아, 다음 시험이 이 문서에서 받은 token을 물려받지 않게
  await new Promise((resolve) => setTimeout(resolve, 0));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  visit('/');
});

describe('PasswordReset', () => {
  it('메일 링크의 token이 있으면 새 비밀번호를 받는다', () => {
    visit('/password-reset?token=mail-token');
    render(<PasswordReset />);

    expect(changeHeading()).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: '이메일' })).toBeNull();
  });

  it.each(['', '?token='])(
    'token이 없거나 비었으면(%j) 재설정 메일을 요청한다',
    (search) => {
      visit(`/password-reset${search}`);
      render(<PasswordReset />);

      expect(requestHeading()).toBeTruthy();
      expect(screen.getByRole('textbox', { name: '이메일' })).toBeTruthy();
    },
  );

  it('고객 재설정은 큰 화면 왼쪽에 바꾸는 순서를 두고, 로그인으로 돌아가는 길은 고객 로그인이다', () => {
    visit('/password-reset');
    render(<PasswordReset />);

    expect(screen.getByText('메일로 새 비밀번호를 정해요')).toBeTruthy();
    expect(
      screen
        .getByRole('link', { name: '로그인으로 돌아가기' })
        .getAttribute('href'),
    ).toBe('/login');
  });

  it('관리자 쪽 재설정은 소개 없이 카드만 두고, 로그인으로 돌아가는 길은 관리자 로그인이다', () => {
    visit('/backoffice/password-reset');
    render(<PasswordReset audience="backoffice" />);

    expect(requestHeading()).toBeTruthy();
    expect(screen.queryByText('메일로 새 비밀번호를 정해요')).toBeNull();
    expect(
      screen
        .getByRole('link', { name: '로그인으로 돌아가기' })
        .getAttribute('href'),
    ).toBe('/backoffice/login');
  });

  it('관리자 쪽 메일 링크로 오면 새 비밀번호를 받고, 돌아가는 길은 관리자 로그인이다', () => {
    visit('/backoffice/password-reset?token=mail-token');
    render(<PasswordReset audience="backoffice" />);

    expect(changeHeading()).toBeTruthy();
    expect(
      screen
        .getByRole('link', { name: '로그인으로 돌아가기' })
        .getAttribute('href'),
    ).toBe('/backoffice/login');
  });
});

describe('PasswordReset: token을 주소에 남기지 않음 (공용 PC)', () => {
  it('처음 읽으면 주소에서 token만 빼고, 주소가 바뀐 뒤에도 새 비밀번호 화면을 이어 간다', async () => {
    visit('/password-reset?token=mail-token&from=mail#top');
    const { rerender } = render(<PasswordReset />);

    await waitFor(() => expect(globalThis.location.search).toBe('?from=mail'));
    expect(globalThis.location.pathname).toBe('/password-reset');
    expect(globalThis.location.hash).toBe('#top');
    // Next가 바뀐 주소로 다시 그린다
    rerender(<PasswordReset />);
    expect(changeHeading()).toBeTruthy();
  });

  it('같은 화면을 새로고침해 주소에 token이 없어도 이 탭에 둔 token으로 같은 화면을 이어 간다', () => {
    sessionStorage.setItem(KEPT, 'mail-token');
    visit('/password-reset');
    openedBy('reload', '/password-reset');
    render(<PasswordReset />);

    expect(changeHeading()).toBeTruthy();
    expect(sessionStorage.getItem(KEPT)).toBe('mail-token');
  });

  it('앞사람이 링크를 연 탭에 주소창으로 새로 들어오면 앞사람 token을 쓰지 않고 지운 뒤 메일 요청 화면이다', async () => {
    sessionStorage.setItem(KEPT, 'previous-token');
    visit('/password-reset');
    openedBy('navigate', '/password-reset');
    render(<PasswordReset />);

    expect(requestHeading()).toBeTruthy();
    expect(changeHeading()).toBeNull();
    await waitFor(() => expect(sessionStorage.getItem(KEPT)).toBeNull());
  });

  it('다른 화면을 새로고침한 뒤 앱 안에서 옮겨 왔으면 앞에서 둔 token을 쓰지 않는다', () => {
    sessionStorage.setItem(KEPT, 'previous-token');
    visit('/password-reset');
    openedBy('reload', '/login');
    render(<PasswordReset />);

    expect(requestHeading()).toBeTruthy();
  });

  it('새로고침인지 알 수 없으면(navigation 항목 없음) 앞에서 둔 token을 쓰지 않는다', () => {
    sessionStorage.setItem(KEPT, 'previous-token');
    visit('/password-reset');
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([]);
    render(<PasswordReset />);

    expect(requestHeading()).toBeTruthy();
  });

  it('다른 화면으로 떠나면 token을 잊어, 나중에 다시 열면 메일 요청 화면이다', async () => {
    visit('/password-reset?token=mail-token');
    const { unmount } = render(<PasswordReset />);
    await waitFor(() => expect(globalThis.location.search).toBe(''));
    expect(sessionStorage.getItem(KEPT)).toBe('mail-token');

    unmount();
    await waitFor(() => expect(sessionStorage.getItem(KEPT)).toBeNull());

    render(<PasswordReset />);
    expect(requestHeading()).toBeTruthy();
  });

  it('쓸 수 없는 링크에서 메일 다시 받기를 누르면 같은 주소여도 메일 요청 화면으로 바뀐다', async () => {
    fakeBackend({
      'POST /api/v1/auth/password-reset': () => apiError(400, 'TOKEN_INVALID'),
    });
    visit('/password-reset?token=used-token');
    const { rerender } = render(<PasswordReset />);
    await waitFor(() => expect(globalThis.location.search).toBe(''));
    rerender(<PasswordReset />);

    fillNewPassword('new-password-1');
    fireEvent.click(screen.getByRole('button', { name: '비밀번호 바꾸기' }));
    const again = await screen.findByRole('link', { name: '메일 다시 받기' });
    // 시험 환경(jsdom)은 문서 이동을 하지 못한다. 같은 주소라 앱에서도 화면은 이동 없이 바뀐다
    again.addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(again);

    expect(requestHeading()).toBeTruthy();
    expect(sessionStorage.getItem(KEPT)).toBeNull();
  });
});
