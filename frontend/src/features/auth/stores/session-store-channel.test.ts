// @vitest-environment jsdom
// 탭 사이 로그아웃 알림(BroadcastChannel)은 브라우저 창이 있을 때만 연다. node 환경 테스트(session-store.test.ts)와 나눈다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBackend, json } from '@/lib/api/test-backend';
import type { SessionUser } from '../types/session';

const me: SessionUser = {
  publicId: 'usr_1',
  email: 'test@example.com',
  role: 'CUSTOMER',
  name: null,
  phone: null,
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

async function signedIn() {
  fakeBackend({
    'GET /api/v1/me': () => json(200, me),
    'POST /api/v1/auth/logout': () => new Response(null, { status: 204 }),
  });
  const store = await import('./session-store');
  await store.startSession('token');
  return {
    ...store,
    status: () => store.useSessionStore.getState().status,
  };
}

beforeEach(() => vi.resetModules());
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe('탭 사이 로그아웃 알림', () => {
  it('같은 쪽(고객 · 관리자) 탭만 끝낸다. 관리자 로그아웃은 고객 창을 끝내지 않는다', async () => {
    const { status } = await signedIn();
    const other = new BroadcastChannel('auth');
    try {
      other.postMessage({ type: 'signed-out', audience: 'backoffice' });
      await settle();
      expect(status()).toBe('authenticated');

      other.postMessage({ type: 'signed-out', audience: 'customer' });
      await settle();
      expect(status()).toBe('guest');
    } finally {
      other.close();
    }
  });

  it('다른 탭에서 로그아웃하면 이 탭 저장소의 flickdone: 기록(말로 만들기 등)도 지운다', async () => {
    const { status } = await signedIn();
    sessionStorage.setItem('flickdone:model-jobs:new', '{"versions":[]}');
    sessionStorage.setItem('flickdone:model-jobs:Q-1:made', 'f_1');
    sessionStorage.setItem('other-app:key', 'keep');
    const other = new BroadcastChannel('auth');
    try {
      other.postMessage({ type: 'signed-out', audience: 'customer' });
      await settle();
      expect(status()).toBe('guest');
      expect(sessionStorage.getItem('flickdone:model-jobs:new')).toBeNull();
      expect(
        sessionStorage.getItem('flickdone:model-jobs:Q-1:made'),
      ).toBeNull();
      expect(sessionStorage.getItem('other-app:key')).toBe('keep');
    } finally {
      other.close();
    }
  });

  it('로그아웃하면 그 쪽을 실어 다른 탭에 알린다', async () => {
    const { signOut } = await signedIn();
    const listener = new BroadcastChannel('auth');
    const received: unknown[] = [];
    listener.addEventListener('message', (event) => received.push(event.data));
    try {
      await signOut();
      await settle();
      expect(received).toContainEqual({
        type: 'signed-out',
        audience: 'customer',
      });
    } finally {
      listener.close();
    }
  });
});
