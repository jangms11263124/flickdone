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
    // 배송지 카드가 열 때 한 번 받는다 (동작은 address-book-card.test.tsx)
    'GET /api/v1/me/addresses': () => json(200, { items: [], limit: 10 }),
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
// 버튼만 훑어도 무엇을 고치는지 들리게 '기본 정보 수정'으로 읽힌다
const editButton = () => button('기본 정보 수정');
const profileCard = () => screen.getByRole('region', { name: '기본 정보' });
const savedStatus = () => within(profileCard()).getByRole('status');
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
  it('이메일 · 이름 · 연락처를 보이고, 비어 있는 항목은 버튼 없이 -로 둔다 (S15P31D110-380)', async () => {
    const calls = renderPage();
    const card = screen.getByRole('region', { name: '기본 정보' });
    const rows = within(card)
      .getAllByRole('term')
      .map((term) => [term.textContent, term.nextElementSibling?.textContent]);
    expect(rows).toEqual([
      ['이메일', 'customer@example.com'],
      ['이름', '김오리'],
      // '-'는 보이기만 하고 화면 읽기 프로그램은 '없음'으로 읽는다
      ['연락처', '-없음'],
    ]);
    expect(within(card).getAllByRole('button')).toHaveLength(1);
    // 쓰임 안내 문장은 두지 않는다
    expect(within(card).queryByText(/받는 분/)).toBeNull();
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
  it('하이픈 없이 저장한 연락처도 하이픈을 넣어 보인다 (5차 QA 1번)', async () => {
    renderPage({
      'GET /api/v1/me': () => json(200, { ...customer, phone: '01012345678' }),
    });
    await screen.findByText('010-1234-5678');
    expect(screen.queryByText('01012345678')).toBeNull();
  });
});

describe('내 정보 고치기', () => {
  it('수정을 누르면 이름 칸으로 포커스가 가고, 바뀐 항목만 보낸 뒤 보기로 돌아와 저장했다고 알린다', async () => {
    const calls = renderPage({
      'PATCH /api/v1/me': ({ body }: BackendCall) =>
        json(200, { ...customer, ...(body as object) }),
    });
    await press(editButton());
    expect(document.activeElement).toBe(screen.getByLabelText('이름'));
    // 이메일은 바꿀 수 없어 입력 칸 없이 보기와 같은 줄로 둔다
    expect(screen.queryByRole('textbox', { name: '이메일' })).toBeNull();
    expect(
      within(profileCard()).getByText('customer@example.com'),
    ).toBeTruthy();
    // 고치는 중에는 머리의 수정을 숨긴다
    expect(screen.queryByRole('button', { name: '기본 정보 수정' })).toBeNull();

    typeInto('이름', '  박오리 ');
    typeInto('연락처', '010-1234-5678');
    await press(button('저장'));

    const patch = calls.find((call) => call.method === 'PATCH');
    expect(patch?.body).toEqual({ name: '박오리', phone: '010-1234-5678' });
    expect(screen.queryByLabelText('이름')).toBeNull();
    expect(savedStatus().textContent).toBe('저장했어요');
    expect(document.activeElement).toBe(editButton());
    expect(screen.getByText('박오리')).toBeTruthy();
    // 헤더 등 같은 사용자 정보를 보는 곳도 바뀐다
    expect(useSessionStore.getState().user).toMatchObject({
      name: '박오리',
      phone: '010-1234-5678',
    });
  });

  it('이름 · 연락처를 비우면 칸 오류로 막고 보내지 않는다 (2차 QA 24)', async () => {
    const calls = renderPage();
    await press(editButton());
    typeInto('이름', ' ');
    await press(button('저장'));
    expect(screen.getByText('이름을 입력해주세요.')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('이름'));
    expect(countCalls(calls, 'PATCH /api/v1/me')).toBe(0);
  });

  it('바뀐 것 없이 저장하거나 취소하면 보내지 않고 보기로 돌아간다', async () => {
    const calls = renderPage();
    await press(editButton());
    await press(button('저장'));
    expect(screen.queryByLabelText('이름')).toBeNull();
    expect(savedStatus().textContent).toBe('');

    await press(editButton());
    typeInto('이름', '박오리');
    await press(button('취소'));
    expect(screen.getByText('김오리')).toBeTruthy();
    expect(document.activeElement).toBe(editButton());
    expect(countCalls(calls, 'PATCH /api/v1/me')).toBe(0);
  });

  it('연락처는 하이픈 꼴로 열고, 이어 칠 때 하이픈을 넣는다 (5차 QA 1번)', async () => {
    renderPage({
      'GET /api/v1/me': () => json(200, { ...customer, phone: '01012345678' }),
    });
    await screen.findByText('010-1234-5678');
    await press(editButton());
    const phone = screen.getByLabelText<HTMLInputElement>('연락처');
    expect(phone.value).toBe('010-1234-5678');
    typeInto('연락처', '01098765432');
    expect(phone.value).toBe('010-9876-5432');
  });

  it('연락처에 글자를 넣으면 보내지 않고 그 칸에 알린다', async () => {
    const calls = renderPage();
    await press(editButton());
    typeInto('연락처', '010-abcd');
    await press(button('저장'));
    const phone = screen.getByLabelText('연락처');
    expect(phone.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(phone);
    expect(
      screen.getByText('연락처를 정확히 입력해주세요. 예: 010-1234-5678'),
    ).toBeTruthy();
    expect(countCalls(calls, 'PATCH /api/v1/me')).toBe(0);
  });

  it('저장하지 못하면 입력을 그대로 두고 버튼 위에 알린 뒤, 잃은 포커스를 저장으로 돌린다', async () => {
    renderPage({
      'PATCH /api/v1/me': () => apiError(500, 'INTERNAL_ERROR'),
    });
    await press(editButton());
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
    await press(editButton());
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

  it('고치는 중 Esc를 누르면 보내지 않고 보기로 돌아간다', async () => {
    const calls = renderPage();
    await press(editButton());
    typeInto('이름', '박오리');
    // 한글 조합 중의 Esc는 조합만 끝낸다
    fireEvent.keyDown(screen.getByLabelText('이름'), {
      key: 'Escape',
      isComposing: true,
    });
    expect(screen.getByLabelText('이름')).toBeTruthy();
    fireEvent.keyDown(screen.getByLabelText('이름'), { key: 'Escape' });
    expect(screen.queryByLabelText('이름')).toBeNull();
    expect(screen.getByText('김오리')).toBeTruthy();
    expect(document.activeElement).toBe(editButton());
    expect(countCalls(calls, 'PATCH /api/v1/me')).toBe(0);
  });

  it('저장했다는 표시는 잠시 뒤 사라진다', async () => {
    // 요청 · 렌더는 그대로 흐르게 두고(shouldAdvanceTime) 표시를 지우는 타이머만 앞당긴다
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderPage({
        'PATCH /api/v1/me': ({ body }: BackendCall) =>
          json(200, { ...customer, ...(body as object) }),
      });
      await press(editButton());
      typeInto('이름', '박오리');
      await press(button('저장'));
      expect(savedStatus().textContent).toBe('저장했어요');
      act(() => {
        vi.advanceTimersByTime(4000);
      });
      expect(savedStatus().textContent).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('띄어쓰기 없는 긴 이름도 칸 안에서 끊는다', () => {
    renderPage(undefined, { ...customer, name: '가'.repeat(100) });
    const name = within(screen.getByRole('region', { name: '기본 정보' }))
      .getAllByRole('definition')
      .find((value) => value.textContent === '가'.repeat(100));
    expect(name?.className).toContain('wrap-anywhere');
  });
});

describe('비밀번호', () => {
  const passwordCard = () => screen.getByRole('region', { name: '비밀번호' });

  it('지금 이메일로 재설정 메일을 보내고, 보냈다고 알린 뒤 다시 받기로 바꾼다', async () => {
    const calls = renderPage({
      'POST /api/v1/auth/password-reset': () => json(202),
    });
    const card = passwordCard();
    // 어느 주소로 가는지 먼저 보인다
    expect(within(card).getByRole('status').textContent).toBe(
      'customer@example.com로 바꾸는 링크를 보내요.',
    );
    await press(
      within(card).getByRole('button', { name: '비밀번호 변경 메일 받기' }),
    );
    expect(
      calls.find((call) => call.path === '/api/v1/auth/password-reset')?.body,
    ).toEqual({ email: 'customer@example.com' });
    expect(within(card).getByRole('status').textContent).toBe(
      '메일을 보냈어요. 1시간 안에 링크에서 바꿔주세요.',
    );
    await press(
      within(card).getByRole('button', { name: '비밀번호 변경 다시 받기' }),
    );
    expect(countCalls(calls, 'POST /api/v1/auth/password-reset')).toBe(2);
    expect(within(card).getByRole('status').textContent).toContain(
      '메일이 오지 않으면 스팸함을 확인해주세요.',
    );
  });

  it('이 화면에서 3번 보냈으면(서버가 1시간에 3번까지만 보냄) 다시 받기를 잠그고 알린다', async () => {
    const calls = renderPage({
      'POST /api/v1/auth/password-reset': () => json(202),
    });
    const card = passwordCard();
    await press(
      within(card).getByRole('button', { name: '비밀번호 변경 메일 받기' }),
    );
    for (let i = 0; i < 2; i += 1) {
      await press(
        within(card).getByRole('button', { name: '비밀번호 변경 다시 받기' }),
      );
    }
    expect(countCalls(calls, 'POST /api/v1/auth/password-reset')).toBe(3);
    expect(
      within(card)
        .getByRole('button', { name: '비밀번호 변경 다시 받기' })
        .hasAttribute('disabled'),
    ).toBe(true);
    expect(within(card).getByRole('status').textContent).toContain(
      '메일은 1시간에 3번까지 보낼 수 있어요.',
    );
  });

  it('너무 많이 요청하면(429) 기다릴 시간을 알린다', async () => {
    renderPage({
      'POST /api/v1/auth/password-reset': () => apiError(429, 'RATE_LIMITED'),
    });
    const card = passwordCard();
    await press(
      within(card).getByRole('button', { name: '비밀번호 변경 메일 받기' }),
    );
    expect(within(card).getByRole('alert').textContent).toBe(
      '잠시 후 다시 시도해주세요. 최대 1시간이 걸려요.',
    );
    // 보내지 못했으므로 처음 안내와 버튼을 그대로 둔다
    expect(
      within(card).getByRole('button', { name: '비밀번호 변경 메일 받기' }),
    ).toBeTruthy();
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

  it('비밀번호를 다시 받아 보내고, 끝나면 로그아웃하고 탈퇴했다고 알린 뒤 홈으로 보낸다', async () => {
    // 로그인을 끝낸 뒤 고객에게 마친 것을 보인다(홈 이동은 jsdom에서 하지 않는다)
    vi.mocked(endWithdrawnSession).mockImplementation((leave) => leave());
    const calls = renderPage({ 'DELETE /api/v1/me': () => json(204) });
    const dialog = await openDialog();
    // 지워지는 것 · 남는 것 · '되돌릴 수 없어요'는 두지 않고, 탈퇴할 수 없는 조건만 비밀번호 전에 알린다 (S15P31D110-380)
    const description = document.getElementById(
      dialog.getAttribute('aria-describedby') ?? '',
    );
    expect(description?.textContent?.startsWith('진행 중인 주문')).toBe(true);
    expect(within(dialog).queryAllByRole('term')).toHaveLength(0);
    expect(dialog.textContent).not.toContain('되돌릴 수 없어요');
    // 닫기(X) 없이 아래 '돌아가기'로 닫는다
    expect(within(dialog).queryByRole('button', { name: '닫기' })).toBeNull();
    expect(
      within(dialog).getByRole('button', { name: '돌아가기' }).dataset.variant,
    ).toBe('quiet');
    expect(
      within(dialog).getByRole('button', { name: '탈퇴하기' }).dataset.variant,
    ).toBe('quiet-danger');
    expect(dialog.textContent).toContain(
      '검토 중인 견적이 있으면 탈퇴할 수 없어요.',
    );
    expect(dialog.textContent).toContain(
      '같은 이메일로 다시 가입할 수 있어요.',
    );
    expect(document.activeElement).toBe(
      within(dialog).getByLabelText('비밀번호'),
    );

    typePassword(dialog, 'secret-pass');
    await submit(dialog);

    const sent = calls.find((call) => call.method === 'DELETE');
    expect(sent?.body).toEqual({ password: 'secret-pass' });
    expect(endWithdrawnSession).toHaveBeenCalledOnce();
    const done = screen.getByRole('dialog', { name: '탈퇴했어요' });
    // 마친 것을 알림 영역으로도 읽고, 할 일(홈으로) 하나만 남긴다. 닫기(X)는 두지 않는다
    expect(within(done).getByRole('status').textContent).toBe('탈퇴했어요');
    expect(document.activeElement).toBe(
      within(done).getByRole('button', { name: '홈으로' }),
    );
    expect(within(done).queryByRole('button', { name: '닫기' })).toBeNull();
    expect(within(done).queryByLabelText('비밀번호')).toBeNull();
  });

  it('보내는 동안에는 닫거나 다시 누를 수 없다', async () => {
    // 응답을 붙잡아 두고, 끝에 풀어 다음 시험에 처리 중(transition)이 남지 않게 한다
    let release: (response: Response) => void = () => {};
    renderPage({
      'DELETE /api/v1/me': () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    });
    const dialog = await openDialog();
    typePassword(dialog, 'secret-pass');
    await submit(dialog);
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
    await act(async () => {
      release(apiError(401, 'INVALID_CREDENTIALS'));
    });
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

  it('끝나지 않은 주문이 있으면(409) 비밀번호 칸과 탈퇴 버튼을 거두고, 무엇 때문인지와 볼 곳만 남긴다', async () => {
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

    expect(
      within(dialog).getByRole('heading', { name: '지금은 탈퇴할 수 없어요' }),
    ).toBeTruthy();
    const alert = within(dialog).getByRole('alert');
    expect(alert.textContent).toContain('진행 중인 주문이 있어요');
    expect(alert.textContent).toContain(
      '주문이 발송되거나 취소되면 탈퇴할 수 있어요.',
    );
    // 이유가 대화상자의 설명으로 이어진다
    expect(dialog.getAttribute('aria-describedby')).toBe(alert.id);
    // 다시 눌러도 같은 결과라 칸과 위험 버튼을 거둔다
    expect(within(dialog).queryByLabelText('비밀번호')).toBeNull();
    expect(
      within(dialog).queryByRole('button', { name: '탈퇴하기' }),
    ).toBeNull();
    const link = within(dialog).getByRole('link', { name: '내 주문 보기' });
    expect(link.getAttribute('href')).toBe('/orders');
    // 꺼진 버튼에서 잃은 포커스는 볼 곳으로
    expect(document.activeElement).toBe(link);
    // 닫기는 아래 하나만(머리의 X를 뺀다)
    expect(
      within(dialog).getAllByRole('button', { name: '닫기' }),
    ).toHaveLength(1);
    expect(countCalls(calls, 'DELETE /api/v1/me')).toBe(1);
    expect(endWithdrawnSession).not.toHaveBeenCalled();
  });

  it('비밀번호가 틀린 뒤에는 칸 아래에서 재설정 메일을 받을 수 있다', async () => {
    const calls = renderPage({
      'DELETE /api/v1/me': () => apiError(401, 'INVALID_CREDENTIALS'),
      'POST /api/v1/auth/password-reset': () => json(202),
    });
    const dialog = await openDialog();
    // 비우고 누른 것처럼 서버까지 가지 않은 오류에는 보이지 않는다
    await submit(dialog);
    expect(
      within(dialog).queryByRole('button', {
        name: '비밀번호 재설정 메일 받기',
      }),
    ).toBeNull();

    typePassword(dialog, 'wrong-pass');
    await submit(dialog);
    await press(
      within(dialog).getByRole('button', { name: '비밀번호 재설정 메일 받기' }),
    );
    expect(
      calls.find((call) => call.path === '/api/v1/auth/password-reset')?.body,
    ).toEqual({ email: 'customer@example.com' });
    expect(
      within(dialog)
        .getAllByRole('status')
        .some(
          (status) =>
            status.textContent ===
            '메일을 보냈어요. 1시간 안에 링크에서 바꿔주세요.',
        ),
    ).toBe(true);
    // 지금 할 일은 메일이라 틀렸다는 빨간 알림을 거둔다
    expect(
      within(dialog).queryByText('비밀번호를 다시 확인해주세요.'),
    ).toBeNull();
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
