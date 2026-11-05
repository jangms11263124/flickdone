// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSessionStore } from '@/features/auth/stores/session-store';
import { apiError, fakeBackend, json } from '@/lib/api/test-backend';
import { QuoteLoadError } from './quote-load-error';

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/quotes/Q-1/edit',
}));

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
  notFound: boolean,
) {
  useSessionStore.setState(state);
  render(<QuoteLoadError notFound={notFound} onRetry={() => {}} />);
}

describe('QuoteLoadError', () => {
  it('비회원이 못 찾은 견적은 로그인으로 바로 보낸다(이유: 견적 보기)', () => {
    renderAs({ status: 'guest', user: null }, true);
    expect(router.replace).toHaveBeenCalledWith(
      '/login?next=%2Fquotes%2FQ-1%2Fedit&reason=view',
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('회원이 못 찾은 견적은 무슨 일인지와 할 일(내 견적 보기)을 보인다', () => {
    renderAs({ status: 'authenticated', user: customer }, true);
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.getByText('견적을 찾을 수 없어요')).toBeTruthy();
    expect(screen.getByText('주소를 확인해주세요')).toBeTruthy();
    expect(screen.getByRole('link', { name: '내 견적 보기' })).toBeTruthy();
  });

  it('비회원이어도 서버 · 연결 오류면 다시 시도', () => {
    renderAs({ status: 'guest', user: null }, false);
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.getByText('견적을 불러오지 못했어요')).toBeTruthy();
    const retry = screen.getByRole('button', { name: '다시 시도' });
    // 할 일이 하나뿐인 화면 전체 실패라 꽉 찬 파랑, 글자를 되풀이하는 아이콘 없이 (docs/ui-rules.md 2.3 · 2.7)
    expect(retry.dataset.variant).toBe('primary');
    expect(retry.querySelector('svg')).toBeNull();
  });
});

describe('QuoteLoadError — 로그인 직후 가져오기를 포기한 견적', () => {
  const FAILED_CLAIM = 'flickdone:failed-claim';

  afterEach(() => {
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  function renderFailedClaim(onRetry: () => void) {
    sessionStorage.setItem(FAILED_CLAIM, 'Q-1');
    useSessionStore.setState({ status: 'authenticated', user: customer });
    render(<QuoteLoadError notFound onRetry={onRetry} />);
  }

  it('"찾을 수 없어요" 대신 다시 가져오기를 두고, 옮기면 견적을 다시 읽는다', async () => {
    const calls = fakeBackend({
      'POST /api/v1/guest-session/claim': () =>
        json(200, { quoteNos: ['Q-1'] }),
    });
    const onRetry = vi.fn();
    renderFailedClaim(onRetry);

    expect(screen.getByText('견적을 가져오지 못했어요')).toBeTruthy();
    const claim = screen.getByRole('button', { name: '다시 가져오기' });
    expect(claim.dataset.variant).toBe('primary');
    expect(claim.querySelector('svg')).toBeNull();
    fireEvent.click(claim);

    await waitFor(() => expect(onRetry).toHaveBeenCalledTimes(1));
    expect(calls[0].body).toEqual({ quoteNo: 'Q-1' });
    expect(sessionStorage.getItem(FAILED_CLAIM)).toBeNull();
  });

  it('가져올 것이 없으면(비회원 세션이 끝남) 찾을 수 없어요와 내 견적 보기로 바꾼다', async () => {
    fakeBackend({
      'POST /api/v1/guest-session/claim': () =>
        apiError(409, 'GUEST_SESSION_NOT_CLAIMABLE'),
    });
    const onRetry = vi.fn();
    renderFailedClaim(onRetry);

    fireEvent.click(screen.getByRole('button', { name: '다시 가져오기' }));

    // "내 견적 보기"는 가져오기 화면의 보조 링크로도 있어, 바뀐 제목을 기다린다(응답이 오기 전에 끝나지 않게)
    await waitFor(() =>
      expect(screen.getByText('견적을 찾을 수 없어요')).toBeTruthy(),
    );
    expect(screen.queryByRole('button', { name: '다시 가져오기' })).toBeNull();
    expect(screen.getByRole('link', { name: '내 견적 보기' })).toBeTruthy();
    expect(sessionStorage.getItem(FAILED_CLAIM)).toBeNull();
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('또 서버 오류면 잠시 후 다시 가져오라고 하고 버튼은 남긴다', async () => {
    fakeBackend({
      'POST /api/v1/guest-session/claim': () => apiError(503, 'INTERNAL_ERROR'),
    });
    renderFailedClaim(vi.fn());

    fireEvent.click(screen.getByRole('button', { name: '다시 가져오기' }));

    // 안내가 먼저 바뀌고 버튼은 바로 뒤에 "가져오는 중"에서 돌아온다. 둘 다 바뀔 때까지 기다린다
    await waitFor(() => {
      expect(screen.getByText('잠시 후 다시 가져와주세요')).toBeTruthy();
      expect(
        screen.getByRole('button', { name: '다시 가져오기' }),
      ).toBeTruthy();
    });
    expect(sessionStorage.getItem(FAILED_CLAIM)).toBe('Q-1');
  });

  it('다른 견적이면 원래대로 찾을 수 없어요', () => {
    sessionStorage.setItem(FAILED_CLAIM, 'Q-OTHER');
    useSessionStore.setState({ status: 'authenticated', user: customer });
    render(<QuoteLoadError notFound onRetry={vi.fn()} />);
    expect(screen.queryByRole('button', { name: '다시 가져오기' })).toBeNull();
    expect(screen.getByRole('link', { name: '내 견적 보기' })).toBeTruthy();
  });
});
