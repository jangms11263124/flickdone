// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { signOut, useSessionStore } from '@/features/auth/stores/session-store';
import type { SessionUser } from '@/features/auth/types/session';
import { CustomerHeader } from './customer-header';

vi.mock('next/navigation', () => ({ usePathname: () => '/orders' }));
vi.mock('@/features/auth/stores/session-store', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/features/auth/stores/session-store')
  >()),
  signOut: vi.fn(),
}));
// 만들던 견적 링크는 이 시험과 상관없어 부르지 않는다
vi.mock('@/features/quotes/hooks/use-latest-draft-quote', () => ({
  useLatestDraftQuote: () => null,
}));

// 샘플 사용자 (GET /me 응답 모양)
const customer: SessionUser = {
  publicId: 'usr_1',
  email: 'customer@example.com',
  role: 'CUSTOMER',
  name: null,
  phone: null,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const logoutButton = () => screen.getByRole('button', { name: '로그아웃' });

async function clickLogout() {
  await act(async () => {
    fireEvent.click(logoutButton());
  });
}

describe('CustomerHeader 로그아웃 실패', () => {
  it('같은 일을 하는 버튼 없이 위의 로그아웃을 가리키고, 포커스를 로그아웃으로 돌린다', async () => {
    vi.mocked(signOut).mockRejectedValue(new Error('network'));
    useSessionStore.setState({ status: 'authenticated', user: customer });
    render(<CustomerHeader />);

    await clickLogout();

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(
      '로그아웃하지 못했어요. 위의 로그아웃을 다시 눌러주세요.',
    );
    // 바로 위 '로그아웃'과 같은 일을 하는 다시 시도는 두지 않는다 (docs/ui-rules.md 2.3)
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(alert.querySelector('svg')).toBeNull();
    // 처리 중에 꺼졌던 버튼으로 포커스가 돌아와 키보드로 바로 다시 누를 수 있다
    expect(document.activeElement).toBe(logoutButton());
  });

  it('또 실패하면 안내를 새로 그려 다시 알린다', async () => {
    vi.mocked(signOut).mockRejectedValue(new Error('network'));
    useSessionStore.setState({ status: 'authenticated', user: customer });
    render(<CustomerHeader />);

    await clickLogout();
    const first = screen.getByRole('alert');
    await clickLogout();

    expect(signOut).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('alert')).not.toBe(first);
  });
});
