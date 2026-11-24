// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AcceptInvite } from './accept-invite';

// useSearchParams는 지금 주소를 읽는다. Next처럼 주소를 바꾼 뒤 다시 그리면(rerender) 바뀐 주소를 본다
const nav = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(globalThis.location.search),
  useRouter: () => ({ replace: nav.replace }),
}));

const KEPT = 'flickdone:link-token:accept-invite';

function visit(path: string) {
  globalThis.history.replaceState(null, '', path);
}

/** 이 문서를 연 방식과 그때 주소(브라우저의 navigation 항목). 주지 않으면 시험 환경 그대로(항목 없음 → 새로고침 아님) */
function openedBy(type: 'reload' | 'navigate', path: string) {
  vi.spyOn(performance, 'getEntriesByType').mockReturnValue([
    { type, name: new URL(path, globalThis.location.href).href },
  ] as unknown as PerformanceEntryList);
}

const formHeading = () =>
  screen.queryByRole('heading', { name: '비밀번호 설정' });

afterEach(async () => {
  cleanup();
  // 화면을 떠나며 예약한 잊기(다음 차례)가 돌아, 다음 시험이 이 문서에서 받은 token을 물려받지 않게
  await new Promise((resolve) => setTimeout(resolve, 0));
  vi.restoreAllMocks();
  sessionStorage.clear();
  visit('/');
});

describe('AcceptInvite', () => {
  it('메일 링크의 token이 있으면 비밀번호를 받는다', () => {
    visit('/accept-invite?token=mail-token');
    render(<AcceptInvite />);

    expect(formHeading()).toBeTruthy();
    expect(screen.getByRole('button', { name: '계정 활성화' })).toBeTruthy();
  });

  it.each(['', '?token='])(
    'token이 없거나 비었으면(%j) 폼 없이 링크를 쓸 수 없다고 안내한다',
    (search) => {
      visit(`/accept-invite${search}`);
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

  it('처음 읽으면 주소에서 token을 빼고, 주소가 바뀐 뒤에도 비밀번호 설정 화면을 이어 간다 (공용 PC)', async () => {
    visit('/accept-invite?token=mail-token');
    const { rerender } = render(<AcceptInvite />);

    await waitFor(() => expect(globalThis.location.search).toBe(''));
    expect(globalThis.location.pathname).toBe('/accept-invite');
    rerender(<AcceptInvite />);
    expect(formHeading()).toBeTruthy();
  });

  it('같은 화면을 새로고침해 주소에 token이 없어도 이 탭에 둔 token으로 같은 화면을 이어 간다', () => {
    sessionStorage.setItem(KEPT, 'mail-token');
    visit('/accept-invite');
    openedBy('reload', '/accept-invite');
    render(<AcceptInvite />);

    expect(formHeading()).toBeTruthy();
  });

  it('앞사람이 초대 링크를 연 탭에 주소창으로 새로 들어오면 앞사람 token을 쓰지 않고 지운다', async () => {
    sessionStorage.setItem(KEPT, 'previous-token');
    visit('/accept-invite');
    openedBy('navigate', '/accept-invite');
    render(<AcceptInvite />);

    expect(formHeading()).toBeNull();
    expect(
      screen.getByRole('heading', { name: '초대 링크를 쓸 수 없어요' }),
    ).toBeTruthy();
    await waitFor(() => expect(sessionStorage.getItem(KEPT)).toBeNull());
  });
});
