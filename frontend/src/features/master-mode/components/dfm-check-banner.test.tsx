// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSessionStore } from '@/features/auth/stores/session-store';
import { DFM_CHECK_CHANGED } from '../api/master-mode-api';
import { DfmCheckBanner } from './dfm-check-banner';

const api = vi.hoisted(() => ({ fetchDfmCheck: vi.fn() }));
vi.mock('../api/master-mode-api', async (original) => ({
  ...(await original<typeof import('../api/master-mode-api')>()),
  ...api,
}));
const nav = vi.hoisted(() => ({ pathname: '/backoffice/ops/reviews' }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));

const signIn = (role: 'OPERATOR' | 'ADMIN') =>
  useSessionStore.setState({
    status: 'authenticated',
    user: {
      publicId: `usr_${role.toLowerCase()}`,
      email: `${role.toLowerCase()}@example.test`,
      role,
      name: null,
      phone: null,
    },
  });

describe('백오피스 DFM 검증 꺼짐 알림', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    nav.pathname = '/backoffice/ops/reviews';
  });
  afterEach(cleanup);

  it('켜져 있으면 아무것도 보이지 않는다', async () => {
    signIn('OPERATOR');
    api.fetchDfmCheck.mockResolvedValue({
      dfmCheckEnabled: true,
      updatedAt: null,
    });
    render(<DfmCheckBanner />);
    await waitFor(() => expect(api.fetchDfmCheck).toHaveBeenCalled());
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('꺼져 있으면 운영자에게 알리고, 켜는 링크는 관리자에게만 보인다', async () => {
    signIn('OPERATOR');
    api.fetchDfmCheck.mockResolvedValue({
      dfmCheckEnabled: false,
      updatedAt: '2026-11-25T05:00:00.000Z',
    });
    const { unmount } = render(<DfmCheckBanner />);
    const status = await screen.findByRole('status');
    expect(status.textContent).toContain('DFM 검증이 꺼져 있어요');
    expect(
      screen.queryByRole('link', { name: '마스터 모드에서 켜기' }),
    ).toBeNull();
    unmount();

    signIn('ADMIN');
    render(<DfmCheckBanner />);
    const link = await screen.findByRole('link', {
      name: '마스터 모드에서 켜기',
    });
    expect(link.getAttribute('href')).toBe('/backoffice/mastermode');
  });

  it('읽지 못하면 업무 화면을 막지 않고 아무것도 보이지 않는다', async () => {
    signIn('OPERATOR');
    api.fetchDfmCheck.mockRejectedValue(new Error('network'));
    render(<DfmCheckBanner />);
    await waitFor(() => expect(api.fetchDfmCheck).toHaveBeenCalled());
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('관리자가 스위치를 바꾸면 바로 다시 읽는다', async () => {
    signIn('ADMIN');
    api.fetchDfmCheck.mockResolvedValueOnce({
      dfmCheckEnabled: true,
      updatedAt: null,
    });
    render(<DfmCheckBanner />);
    await waitFor(() => expect(api.fetchDfmCheck).toHaveBeenCalledTimes(1));
    api.fetchDfmCheck.mockResolvedValueOnce({
      dfmCheckEnabled: false,
      updatedAt: '2026-11-25T05:00:00.000Z',
    });
    act(() => {
      globalThis.dispatchEvent(new Event(DFM_CHECK_CHANGED));
    });
    expect(await screen.findByRole('status')).toBeTruthy();
    expect(api.fetchDfmCheck).toHaveBeenCalledTimes(2);
  });
});
