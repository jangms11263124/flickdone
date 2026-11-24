// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSessionStore } from '../stores/session-store';
import { RequireAuth } from './require-auth';

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const customer = {
  publicId: 'usr_1',
  email: 'test@example.com',
  role: 'CUSTOMER' as const,
  name: null,
  phone: null,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderAs(
  state: Parameters<typeof useSessionStore.setState>[0],
  allowGuest: boolean,
) {
  useSessionStore.setState(state);
  render(
    <RequireAuth roles={['CUSTOMER']} allowGuest={allowGuest}>
      <p>본문</p>
    </RequireAuth>,
  );
}

describe('RequireAuth', () => {
  it('비회원 허용 화면(견적 시작 · 제작 조건 · 견적서)은 비회원에게도 보인다', () => {
    renderAs({ status: 'guest', user: null }, true);
    expect(screen.getByText('본문')).toBeTruthy();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('로그인 필요 화면(주문 확정 · 내 견적)은 비회원을 로그인으로 보낸다', () => {
    renderAs({ status: 'guest', user: null }, false);
    expect(screen.queryByText('본문')).toBeNull();
    expect(router.replace).toHaveBeenCalledWith(
      expect.stringMatching(/^\/login\?next=/),
    );
  });

  it('비회원 허용 화면이어도 운영자는 자기 기본 화면으로 보낸다', () => {
    renderAs(
      { status: 'authenticated', user: { ...customer, role: 'OPERATOR' } },
      true,
    );
    expect(screen.queryByText('본문')).toBeNull();
    expect(router.replace).toHaveBeenCalledWith('/backoffice/ops/reviews');
  });

  it('로그인 상태를 되살리는 중에는 아무것도 그리지 않는다', () => {
    renderAs({ status: 'loading', user: null }, true);
    expect(screen.queryByText('본문')).toBeNull();
  });
});

describe('RequireAuth: 보는 사람이 바뀜 (공용 PC)', () => {
  // 안에서 불러온 자료 대신 처음 그릴 때 정한 값을 둔다. 다시 그려지면(처음부터 불러오면) 값이 바뀐다
  let mounts = 0;
  function Loaded() {
    const [round] = useState(() => {
      mounts += 1;
      return mounts;
    });
    return <p>불러온 자료 {round}</p>;
  }

  function renderLoaded(state: Parameters<typeof useSessionStore.setState>[0]) {
    mounts = 0;
    useSessionStore.setState(state);
    render(
      <RequireAuth roles={['CUSTOMER']} allowGuest>
        <Loaded />
      </RequireAuth>,
    );
  }

  it('비회원 허용 화면(견적서 등)은 다른 탭 로그아웃 · 로그인 만료로 비회원이 되면 앞 사람 자료를 버리고 처음부터 그린다', () => {
    renderLoaded({ status: 'authenticated', user: customer });
    expect(screen.getByText('불러온 자료 1')).toBeTruthy();

    act(() => useSessionStore.setState({ status: 'guest', user: null }));

    expect(screen.queryByText('불러온 자료 1')).toBeNull();
    expect(screen.getByText('불러온 자료 2')).toBeTruthy();
  });

  it('다른 계정으로 바뀌면 처음부터 그린다', () => {
    renderLoaded({ status: 'authenticated', user: customer });

    act(() =>
      useSessionStore.setState({
        status: 'authenticated',
        user: { ...customer, publicId: 'usr_2' },
      }),
    );

    expect(screen.getByText('불러온 자료 2')).toBeTruthy();
  });

  it('비회원이 로그인해 회원이 되면 회원 권한으로 처음부터 그린다', () => {
    renderLoaded({ status: 'guest', user: null });

    act(() =>
      useSessionStore.setState({ status: 'authenticated', user: customer }),
    );

    expect(screen.getByText('불러온 자료 2')).toBeTruthy();
  });

  it('같은 사람의 정보만 바뀌면(내 정보 고침) 그대로 둔다', () => {
    renderLoaded({ status: 'authenticated', user: customer });

    act(() =>
      useSessionStore.setState({
        status: 'authenticated',
        user: { ...customer, name: '김오리' },
      }),
    );

    expect(screen.getByText('불러온 자료 1')).toBeTruthy();
  });
});
