// 정책 화면(재질 · 후공정 · 장비, 단가 정책, 검토 조건) 시험이 함께 쓰는 준비 · 흐름 도우미. 시험 파일이 아니라 vitest가 직접 실행하지 않는다.
import { Component, type ReactNode } from 'react';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { useSessionStore } from '@/features/auth/stores/session-store';
import { setAccessToken } from '@/lib/api';
import {
  apiError,
  fakeBackend,
  json,
  type BackendCall,
} from '@/lib/api/test-backend';
import { samplePolicy } from '../test/sample-policy';
import type { ServerIssue } from '../utils/save-error';

export const POLICY = 'GET /api/v1/admin/policy';
export const SETTING = (key: string) => `PATCH /api/v1/admin/settings/${key}`;
export const NEXT_VERSION = '2026-11-04T07:00:00.000Z'; // 한국 시간 2026-11-04 16:00

export const signIn = (role: 'ADMIN' | 'OPERATOR') =>
  useSessionStore.setState({
    status: 'authenticated',
    user: {
      publicId: 'usr_1',
      email: 'staff@example.com',
      role,
      name: '담당자',
      phone: null,
    },
  });
export const bodyOf = (calls: BackendCall[], key: string) =>
  calls.find((call) => `${call.method} ${call.path}` === key)?.body;
export const countOf = (calls: BackendCall[], key: string) =>
  calls.filter((call) => `${call.method} ${call.path}` === key).length;
export const change = (element: HTMLElement, value: string) =>
  fireEvent.change(element, { target: { value } });

/** 시험마다 토큰을 넣고, 끝나면 화면 · 전역 대체 · 스파이를 되돌린다 */
export function setupPolicyScreenTests(): void {
  beforeEach(() => {
    setAccessToken('test-token');
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
}

/** 서버의 400 VALIDATION_FAILED 응답 */
export const validationFailed = (fields: ServerIssue[], message = 'x') =>
  json(400, {
    error: { code: 'VALIDATION_FAILED', message, details: { fields } },
  });

class Boundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    return this.state.error ? (
      <p>경계가 받음: {this.state.error.name}</p>
    ) : (
      this.props.children
    );
  }
}

/** 권한 오류(403)를 화면이 삼키지 않고 오류 경계(백오피스 오류 화면)까지 넘기는지 본다 */
export async function expectForbiddenReachesBoundary(screenElement: ReactNode) {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  fakeBackend({ [POLICY]: () => apiError(403, 'FORBIDDEN') });
  signIn('ADMIN');
  render(<Boundary>{screenElement}</Boundary>);
  expect(await screen.findByText(/경계가 받음: ApiError/)).toBeTruthy();
}

/** 저장을 누르고 대화상자가 닫힐 때까지 기다린다 */
export async function saveAndWaitClosed(dialog: HTMLElement) {
  fireEvent.click(within(dialog).getByRole('button', { name: '저장' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

/** 잘못된 입력은 서버로 보내지 않고(key 요청 0건) 첫 오류 칸(label)에 포커스한다 */
export function expectNotSentAndFocused(
  dialog: HTMLElement,
  calls: BackendCall[],
  key: string,
  label: string,
) {
  expect(document.activeElement).toBe(within(dialog).getByLabelText(label));
  expect(countOf(calls, key)).toBe(0);
}

/** 오류가 난 칸을 고치면 그 칸의 오류 문구가 사라진다 */
export function expectErrorClearsOnChange(
  dialog: HTMLElement,
  label: string,
  value: string,
  message: string,
) {
  change(within(dialog).getByLabelText(label), value);
  expect(within(dialog).queryByText(message)).toBeNull();
}

/** 응답을 붙잡아 두었다가 release를 부르면 그때 만든 응답을 보낸다(저장 중 상태를 보려고) */
export function heldResponse(response: () => Response) {
  let send: () => void = () => undefined;
  return {
    handler: () =>
      new Promise<Response>((resolve) => {
        send = () => resolve(response());
      }),
    release: () => send(),
  };
}

/** 취소하면 서버에 아무것도 보내지 않고(정책 조회만 남고) 닫는다 */
export async function expectCancelSendsNothing(
  dialog: HTMLElement,
  calls: BackendCall[],
) {
  fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(calls.map((c) => c.method)).toEqual(['GET']);
}

/**
 * 버전 충돌(409) 안내에서 최신 정책을 다시 불러오면 대화상자를 닫고,
 * 다시 받은 정책 버전과 다시 저장하라는 안내를 보인다.
 * @param screenReady 다시 불러온 화면이 그려질 때까지 기다린다
 */
export async function expectConflictReload(
  dialog: HTMLElement,
  calls: BackendCall[],
  screenReady: () => Promise<unknown>,
) {
  const alert = await within(dialog).findByRole('alert');
  expect(alert.textContent).toContain('다른 관리자가 먼저 정책을 저장했어요');
  fireEvent.click(
    within(alert).getByRole('button', { name: '최신 정책 다시 불러오기' }),
  );

  await waitFor(() => expect(countOf(calls, POLICY)).toBe(2));
  await screenReady();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByText(/최신 정책을 다시 불러왔어요/).textContent).toContain(
    '다시 저장해주세요',
  );
  expect(
    screen.getByRole('heading', { level: 1 }).parentElement?.textContent,
  ).toContain('2026-11-04 16:00');
}

/**
 * 저장을 두 번 눌러도 요청은 한 번만 가고, 저장하는 동안 버튼이 잠긴다.
 * @param release 붙잡아 둔 저장 응답을 보낸다. 보내면 대화상자가 닫힌다
 */
export async function expectSingleSave(
  dialog: HTMLElement,
  calls: BackendCall[],
  key: string,
  release: () => void,
) {
  const save = within(dialog).getByRole('button', { name: '저장' });
  fireEvent.click(save);
  fireEvent.click(save);

  await waitFor(() =>
    expect(
      within(dialog).getByRole('button', { name: '저장 중' }),
    ).toBeTruthy(),
  );
  expect(
    (
      within(dialog).getByRole('button', {
        name: '취소',
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(countOf(calls, key)).toBe(1);
  release();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

/** 불러오기에 실패하면 안내와 다시 시도를 보여 주고(다시 시도하면 readyRegion이 보인다), 정책이 없으면(404) 그 안내를 보여 준다 */
export async function expectLoadFailureThenMissing(
  screenElement: ReactNode,
  readyRegion: string,
) {
  let attempts = 0;
  const calls = fakeBackend({
    [POLICY]: () =>
      ++attempts === 1
        ? apiError(500, 'INTERNAL_ERROR')
        : json(200, samplePolicy),
  });
  signIn('ADMIN');
  render(screenElement);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('불러오지 못했어요');
  fireEvent.click(within(alert).getByRole('button', { name: '다시 시도' }));
  await screen.findByRole('region', { name: readyRegion });
  expect(countOf(calls, POLICY)).toBe(2);

  cleanup();
  fakeBackend({ [POLICY]: () => apiError(404, 'NOT_FOUND') });
  render(screenElement);
  expect((await screen.findByRole('alert')).textContent).toContain(
    '아직 등록된 정책이 없어요',
  );
}
