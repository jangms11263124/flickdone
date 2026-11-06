// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  endWithdrawnSession,
  useSessionStore,
} from '@/features/auth/stores/session-store';
import type { SessionUser } from '@/features/auth/types/session';
import {
  apiError,
  countCalls,
  fakeBackend,
  json,
  type BackendCall,
} from '@/lib/api/test-backend';
import { MyAccount } from './my-account';

vi.mock('@/features/auth/stores/session-store', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/features/auth/stores/session-store')
  >()),
  // 성공하면 홈으로 새로 여는데, jsdom은 페이지 이동을 하지 못한다
  endWithdrawnSession: vi.fn(),
}));

// 샘플 사용자 (GET /me 응답 모양)
const customer: SessionUser = {
  publicId: 'usr_1',
  email: 'customer@example.com',
  role: 'CUSTOMER',
  name: '김오리',
  phone: null,
};

type Routes = Parameters<typeof fakeBackend>[0];

function renderPage(routes: Routes = {}, user: SessionUser = customer) {
  useSessionStore.setState({ status: 'authenticated', user });
  const calls = fakeBackend({
    'GET /api/v1/me': () => json(200, user),
    ...routes,
  });
  render(<MyAccount />);
  return calls;
}

const press = async (element: HTMLElement) => {
  await act(async () => {
    fireEvent.click(element);
  });
};
const button = (name: string) => screen.getByRole('button', { name });
const typeInto = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  vi.mocked(endWithdrawnSession).mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('내 정보 보기', () => {
  it('이메일 · 이름 · 연락처를 보이고, 비어 있는 항목은 없음으로 보인다', async () => {
    const calls = renderPage();
    const card = screen.getByRole('region', { name: '기본 정보' });
    const rows = within(card)
      .getAllByRole('term')
      .map((term) => [term.textContent, term.nextElementSibling?.textContent]);
    expect(rows).toEqual([
      ['이메일', 'customer@example.com'],
      ['이름', '김오리'],
      ['연락처', '없음'],
    ]);
    // 열 때 한 번 더 받아 다른 탭 · 기기에서 고친 정보에 맞춘다
    await waitFor(() => expect(countCalls(calls, 'GET /api/v1/me')).toBe(1));
  });

  it('열 때 다시 받은 정보로 맞춘다', async () => {
    renderPage({
      'GET /api/v1/me': () =>
        json(200, { ...customer, phone: '010-1234-5678' }),
    });
    await screen.findByText('010-1234-5678');
  });
});

describe('내 정보 고치기', () => {
  it('고치기를 누르면 이름 칸으로 포커스가 가고, 바뀐 항목만 보낸 뒤 보기로 돌아와 저장했다고 알린다', async () => {
    const calls = renderPage({
      'PATCH /api/v1/me': ({ body }: BackendCall) =>
        json(200, { ...customer, ...(body as object) }),
    });
    await press(button('고치기'));
    expect(document.activeElement).toBe(screen.getByLabelText('이름'));
    // 이메일은 바꿀 수 없어 입력 칸 없이 보기와 같은 줄로 둔다
    expect(screen.queryByRole('textbox', { name: '이메일' })).toBeNull();
    expect(screen.getByText('customer@example.com')).toBeTruthy();
    // 고치는 중에는 머리의 고치기를 숨긴다
    expect(screen.queryByRole('button', { name: '고치기' })).toBeNull();

    typeInto('이름', '  박오리 ');
    typeInto('연락처', '010-1234-5678');
    await press(button('저장'));

    const patch = calls.find((call) => call.method === 'PATCH');
    expect(patch?.body).toEqual({ name: '박오리', phone: '010-1234-5678' });
    expect(screen.queryByLabelText('이름')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('저장했어요');
    expect(document.activeElement).toBe(button('고치기'));
    expect(screen.getByText('박오리')).toBeTruthy();
    // 헤더 등 같은 사용자 정보를 보는 곳도 바뀐다
    expect(useSessionStore.getState().user).toMatchObject({
      name: '박오리',
      phone: '010-1234-5678',
    });
  });

  it('비운 항목은 null로 지운다', async () => {
    const calls = renderPage({
      'PATCH /api/v1/me': () => json(200, { ...customer, name: null }),
    });
    await press(button('고치기'));
    typeInto('이름', ' ');
    await press(button('저장'));
    expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({
      name: null,
    });
    expect(
      within(screen.getByRole('region', { name: '기본 정보' })).getAllByText(
        '없음',
      ),
    ).toHaveLength(2);
  });

  it('바뀐 것 없이 저장하거나 취소하면 보내지 않고 보기로 돌아간다', async () => {
    const calls = renderPage();
    await press(button('고치기'));
    await press(button('저장'));
    expect(screen.queryByLabelText('이름')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('');

    await press(button('고치기'));
    typeInto('이름', '박오리');
    await press(button('취소'));
    expect(screen.getByText('김오리')).toBeTruthy();
    expect(document.activeElement).toBe(button('고치기'));
    expect(countCalls(calls, 'PATCH /api/v1/me')).toBe(0);
  });

  it('연락처에 글자를 넣으면 보내지 않고 그 칸에 알린다', async () => {
    const calls = renderPage();
    await press(button('고치기'));
    typeInto('연락처', '010-abcd');
    await press(button('저장'));
    const phone = screen.getByLabelText('연락처');
    expect(phone.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(phone);
    expect(screen.getByText('연락처를 숫자로 입력해주세요.')).toBeTruthy();
    expect(countCalls(calls, 'PATCH /api/v1/me')).toBe(0);
  });

  it('저장하지 못하면 입력을 그대로 두고 버튼 위에 알린 뒤, 잃은 포커스를 저장으로 돌린다', async () => {
    renderPage({
      'PATCH /api/v1/me': () => apiError(500, 'INTERNAL_ERROR'),
    });
    await press(button('고치기'));
    typeInto('이름', '박오리');
    // 누른 버튼이 처리 중에 꺼져 포커스를 잃은 상태
    (document.activeElement as HTMLElement).blur();
    await press(button('저장'));
    expect(screen.getByRole('alert').textContent).toBe(
      '저장하지 못했어요. 잠시 후 다시 시도해주세요.',
    );
    expect(screen.getByLabelText('이름')).toHaveProperty('value', '박오리');
    expect(useSessionStore.getState().user?.name).toBe('김오리');
    expect(document.activeElement).toBe(button('저장'));
  });

  it('고치는 동안 다른 탭에서 바뀐 정보를 받아도 손대지 않은 칸은 보내지 않는다', async () => {
    const calls = renderPage({
      'PATCH /api/v1/me': ({ body }: BackendCall) =>
        json(200, { ...customer, name: '박오리', ...(body as object) }),
    });
    await press(button('고치기'));
    // 열 때 다시 받은 GET /me가 늦게 와 이름이 바뀜
    act(() => {
      useSessionStore.setState({ user: { ...customer, name: '박오리' } });
    });
    typeInto('연락처', '010-1234-5678');
    await press(button('저장'));
    expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({
      phone: '010-1234-5678',
    });
  });

  it('띄어쓰기 없는 긴 이름도 칸 안에서 끊는다', () => {
    renderPage(undefined, { ...customer, name: '가'.repeat(100) });
    const name = within(screen.getByRole('region', { name: '기본 정보' }))
      .getAllByRole('definition')
      .find((value) => value.textContent === '가'.repeat(100));
    expect(name?.className).toContain('wrap-anywhere');
  });
});

describe('탈퇴', () => {
  const openDialog = async () => {
    await press(button('탈퇴하기'));
    return screen.getByRole('dialog', { name: '탈퇴할까요?' });
  };
  const submit = (dialog: HTMLElement) =>
    press(within(dialog).getByRole('button', { name: '탈퇴하기' }));
  const typePassword = (dialog: HTMLElement, value: string) =>
    fireEvent.change(within(dialog).getByLabelText('비밀번호'), {
      target: { value },
    });

  it('비밀번호를 다시 받아 보내고, 끝나면 로그아웃하고 떠난다', async () => {
    const calls = renderPage({ 'DELETE /api/v1/me': () => json(204) });
    const dialog = await openDialog();
    expect(dialog.textContent).toContain(
      '주문하지 않은 견적과 올린 파일은 지워지고 되돌릴 수 없어요.',
    );
    expect(document.activeElement).toBe(
      within(dialog).getByLabelText('비밀번호'),
    );

    typePassword(dialog, 'secret-pass');
    await submit(dialog);

    const sent = calls.find((call) => call.method === 'DELETE');
    expect(sent?.body).toEqual({ password: 'secret-pass' });
    expect(endWithdrawnSession).toHaveBeenCalledOnce();
    // 떠나는 동안 닫거나 다시 누를 수 없다
    expect(
      within(dialog)
        .getByRole('button', { name: '탈퇴하는 중' })
        .hasAttribute('disabled'),
    ).toBe(true);
    expect(
      within(dialog)
        .getByRole('button', { name: '돌아가기' })
        .hasAttribute('disabled'),
    ).toBe(true);
  });

  it('비밀번호를 비우면 보내지 않는다', async () => {
    const calls = renderPage();
    const dialog = await openDialog();
    await submit(dialog);
    expect(within(dialog).getByText('비밀번호를 입력해주세요.')).toBeTruthy();
    expect(countCalls(calls, 'DELETE /api/v1/me')).toBe(0);
  });

  it('비밀번호가 틀리면(401 INVALID_CREDENTIALS) 칸 아래에 알리고 다시 입력하게 한다', async () => {
    renderPage({
      'DELETE /api/v1/me': () => apiError(401, 'INVALID_CREDENTIALS'),
    });
    const dialog = await openDialog();
    typePassword(dialog, 'wrong-pass');
    await submit(dialog);

    const input = within(dialog).getByLabelText('비밀번호');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(input);
    expect(
      within(dialog).getByText('비밀번호를 다시 확인해주세요.'),
    ).toBeTruthy();
    expect(endWithdrawnSession).not.toHaveBeenCalled();
    // 로그인이 끝난 것이 아니므로 그대로 둔다
    expect(useSessionStore.getState().status).toBe('authenticated');
  });

  it('끝나지 않은 주문이 있으면(409) 무엇 때문인지와 볼 곳을 알리고 탈퇴 버튼을 잠근다', async () => {
    const calls = renderPage({
      'DELETE /api/v1/me': () =>
        json(409, {
          error: {
            code: 'ACCOUNT_HAS_ACTIVE_ITEMS',
            message: '…',
            details: { reason: 'ORDER_IN_PROGRESS' },
          },
        }),
    });
    const dialog = await openDialog();
    typePassword(dialog, 'secret-pass');
    (document.activeElement as HTMLElement).blur();
    await submit(dialog);

    const alert = within(dialog).getByRole('alert');
    expect(alert.textContent).toContain('진행 중인 주문이 있어요');
    expect(alert.textContent).toContain(
      '주문이 출고되거나 취소되면 탈퇴할 수 있어요.',
    );
    expect(
      within(alert)
        .getByRole('link', { name: '내 주문 보기' })
        .getAttribute('href'),
    ).toBe('/orders');
    const confirm = within(dialog).getByRole('button', { name: '탈퇴하기' });
    expect(confirm.hasAttribute('disabled')).toBe(true);
    // 잠긴 버튼에서 잃은 포커스는 돌아가기로
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: '돌아가기' }),
    );
    await press(confirm);
    expect(countCalls(calls, 'DELETE /api/v1/me')).toBe(1);
    expect(endWithdrawnSession).not.toHaveBeenCalled();
  });

  it('연결 · 서버 오류면 버튼 위에 알리고, 잃은 포커스를 다시 누를 수 있는 탈퇴하기로 돌린다', async () => {
    renderPage({
      'DELETE /api/v1/me': () => apiError(500, 'INTERNAL_ERROR'),
    });
    const dialog = await openDialog();
    typePassword(dialog, 'secret-pass');
    (document.activeElement as HTMLElement).blur();
    await submit(dialog);
    expect(within(dialog).getByRole('alert').textContent).toBe(
      '탈퇴하지 못했어요. 잠시 후 다시 시도해주세요.',
    );
    const confirm = within(dialog).getByRole('button', { name: '탈퇴하기' });
    expect(confirm.hasAttribute('disabled')).toBe(false);
    expect(document.activeElement).toBe(confirm);
  });

  it('닫았다 다시 열면 처음 상태로 연다', async () => {
    renderPage({
      'DELETE /api/v1/me': () => apiError(401, 'INVALID_CREDENTIALS'),
    });
    let dialog = await openDialog();
    typePassword(dialog, 'wrong-pass');
    await submit(dialog);
    await press(within(dialog).getByRole('button', { name: '돌아가기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    dialog = await openDialog();
    expect(within(dialog).getByLabelText('비밀번호')).toHaveProperty(
      'value',
      '',
    );
    expect(within(dialog).queryByText('비밀번호를 다시 확인해주세요.')).toBe(
      null,
    );
  });
});
