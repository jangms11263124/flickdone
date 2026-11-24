// 새 비밀번호 두 칸 폼(초대 수락 · 비밀번호 재설정) 시험이 같이 쓰는 도우미
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { expect, vi, type Mock } from 'vitest';
import { setAccessToken } from '@/lib/api';
import { useSessionStore } from '../stores/session-store';

/** 시험마다 화면 · 가짜 서버 · 로그인 상태 · 라우터 기록을 처음으로 되돌린다 */
export function resetNewPasswordTest(router: { replace: Mock }) {
  cleanup();
  vi.unstubAllGlobals();
  router.replace.mockReset();
  setAccessToken(null);
  useSessionStore.setState({ status: 'loading', user: null });
}

export const passwordInput = (name: string) =>
  document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;

export const fillNewPassword = (password: string, confirm = password) => {
  fireEvent.change(passwordInput('password'), {
    target: { value: password },
  });
  fireEvent.change(passwordInput('passwordConfirm'), {
    target: { value: confirm },
  });
};

/** 8자보다 짧으면 첫 칸, 확인 칸이 다르면 확인 칸으로 포커스하고 칸 오류를 보인다 (요청 여부는 부른 쪽이 센다) */
export function expectNewPasswordErrors(submit: () => void, password: string) {
  fillNewPassword('short');
  submit();
  expect(document.activeElement).toBe(passwordInput('password'));
  expect(screen.getByText('비밀번호를 8자 이상 입력해주세요.')).toBeTruthy();

  fillNewPassword(password, `${password}x`);
  submit();
  expect(document.activeElement).toBe(passwordInput('passwordConfirm'));
  expect(screen.getByText('위 비밀번호와 똑같이 입력해주세요.')).toBeTruthy();
}

/**
 * 다른 계정으로 로그인한 채 끝냈을 때: 로그인 화면으로 보내지 않고 이 화면에서 끝났다고 알린다.
 * 제목으로 포커스를 옮기고, 그 사람의 기본 화면으로 가는 '계속하기'만 둔다
 */
export async function expectSignedInNotice(
  title: string,
  home: string,
  router: { replace: Mock },
) {
  const heading = await screen.findByRole('heading', { name: title });
  expect(document.activeElement).toBe(heading);
  expect(
    screen.getByRole('link', { name: '계속하기' }).getAttribute('href'),
  ).toBe(home);
  expect(
    screen.queryByRole('link', { name: '로그인으로 돌아가기' }),
  ).toBeNull();
  expect(router.replace).not.toHaveBeenCalled();
}
