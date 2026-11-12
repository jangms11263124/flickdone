// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createThemeController } from './theme-store';
import { THEME_STORAGE_KEY } from './theme-config';

let media: MediaQueryList;
let dark: boolean;
const cleanups: Array<() => void> = [];

beforeEach(() => {
  window.history.replaceState(null, '', '/orders');
  localStorage.clear();
  dark = false;
  media = new EventTarget() as MediaQueryList;
  Object.defineProperty(media, 'matches', { get: () => dark });
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => media),
  );
  document.documentElement.dataset.theme = 'dark';
});

afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function start(enabled = true) {
  const controller = createThemeController(enabled);
  cleanups.push(controller.subscribe(vi.fn()));
  return controller;
}

function systemChange(value: boolean) {
  dark = value;
  media.dispatchEvent(new Event('change'));
}

describe('전역 테마', () => {
  it('최초 방문은 시스템을 따르고 OS 변경을 반영한다', () => {
    const controller = start();
    expect(controller.getSnapshot()).toEqual({
      preference: 'system',
      resolvedTheme: 'light',
    });
    systemChange(true);
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('명시한 선택을 저장하고 OS가 바뀌어도 유지한다', () => {
    const controller = start();
    controller.setPreference('light');
    systemChange(true);
    expect(controller.getSnapshot()).toEqual({
      preference: 'light',
      resolvedTheme: 'light',
    });
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(createThemeController(true).getSnapshot().preference).toBe('light');
  });

  it('랜딩에 들어가도 선택을 덮어쓰지 않고 복귀 시 복원한다', () => {
    const controller = start();
    controller.setPreference('light');
    controller.setPathname('/');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    controller.setPathname('/login');
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('랜딩에서 OS가 바뀌면 복귀 시 최신 시스템 테마를 적용한다', () => {
    const controller = start();
    controller.setPathname('/');
    systemChange(true);
    systemChange(false);
    expect(document.documentElement.dataset.theme).toBe('dark');
    controller.setPathname('/exhibits');
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('다른 탭의 선택 변경과 전체 저장소 삭제를 반영한다', () => {
    const controller = start();
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: THEME_STORAGE_KEY,
        newValue: 'dark',
        storageArea: localStorage,
      }),
    );
    expect(controller.getSnapshot().resolvedTheme).toBe('dark');
    window.dispatchEvent(
      new StorageEvent('storage', { key: null, storageArea: localStorage }),
    );
    expect(controller.getSnapshot()).toEqual({
      preference: 'system',
      resolvedTheme: 'light',
    });
  });

  it('관련 없는 저장소 이벤트와 sessionStorage 변경을 무시한다', () => {
    const controller = start();
    const snapshot = controller.getSnapshot();
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'other', newValue: 'dark' }),
    );
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: THEME_STORAGE_KEY,
        newValue: 'dark',
        storageArea: sessionStorage,
      }),
    );
    expect(controller.getSnapshot()).toBe(snapshot);
  });

  it('잘못된 저장 값은 시스템 설정으로 복구한다', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'invalid');
    expect(start().getSnapshot().preference).toBe('system');
  });

  it('저장소가 차단되어도 현재 탭의 선택과 경로 복귀가 동작한다', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const controller = start();
    controller.setPreference('light');
    controller.setPathname('/');
    controller.setPathname('/orders');
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('공개 스위치가 꺼져 있으면 저장값과 OS에 관계없이 다크를 유지한다', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    const controller = start(false);
    controller.setPreference('system');
    systemChange(false);
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
  });

  it('마지막 구독이 해제되면 OS·저장소 이벤트를 해제한다', () => {
    const controller = createThemeController(true);
    const listener = vi.fn();
    const unsubscribe = controller.subscribe(listener);
    unsubscribe();
    systemChange(true);
    window.dispatchEvent(
      new StorageEvent('storage', { key: THEME_STORAGE_KEY, newValue: 'dark' }),
    );
    expect(listener).not.toHaveBeenCalled();
  });

  it('matchMedia 미지원 환경에서도 명시적 테마 선택이 동작한다', () => {
    vi.stubGlobal('matchMedia', undefined);
    const controller = start();
    controller.setPreference('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
});

describe('첫 페인트 스크립트', () => {
  it.each([
    {
      enabled: true,
      path: '/orders',
      saved: 'light',
      osDark: true,
      expected: 'light',
    },
    {
      enabled: true,
      path: '/login',
      saved: null,
      osDark: false,
      expected: 'light',
    },
    {
      enabled: true,
      path: '/orders',
      saved: 'system',
      osDark: true,
      expected: 'dark',
    },
    {
      enabled: true,
      path: '/',
      saved: 'light',
      osDark: false,
      expected: 'dark',
    },
    {
      enabled: false,
      path: '/orders',
      saved: 'light',
      osDark: false,
      expected: 'dark',
    },
  ])(
    '초기 정책과 런타임 정책이 일치한다: $path / $saved / $enabled',
    async ({ enabled, path, saved, osDark, expected }) => {
      vi.resetModules();
      vi.stubEnv('NEXT_PUBLIC_THEME_ENABLED', String(enabled));
      window.history.replaceState(null, '', path);
      if (saved) localStorage.setItem(THEME_STORAGE_KEY, saved);
      dark = osDark;
      const { THEME_BOOTSTRAP_SCRIPT } = await import('./theme-config');
      Function(THEME_BOOTSTRAP_SCRIPT)();
      expect(document.documentElement.dataset.theme).toBe(expected);
      expect(createThemeController(enabled).getSnapshot().resolvedTheme).toBe(
        expected,
      );
    },
  );
});
