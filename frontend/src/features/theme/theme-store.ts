import {
  parseThemePreference,
  resolveTheme,
  THEME_ENABLED,
  THEME_STORAGE_KEY,
  type ResolvedTheme,
  type ThemePreference,
} from './theme-config';

type ThemeSnapshot = Readonly<{
  preference: ThemePreference;
  resolvedTheme: ResolvedTheme;
}>;

export const SERVER_THEME: ThemeSnapshot = {
  preference: 'system',
  resolvedTheme: 'dark',
};

/** 창마다 하나. 저장 실패 시에도 현재 탭의 선택은 메모리에 유지한다. */
export function createThemeController(enabled: boolean) {
  const listeners = new Set<() => void>();
  let pathname = window.location.pathname;
  let media: MediaQueryList | undefined;
  try {
    media = window.matchMedia('(prefers-color-scheme: dark)');
  } catch {
    // matchMedia가 없으면 시스템의 라이트 값을 기본으로 사용한다.
  }
  let preference: ThemePreference = 'system';
  const readPreference = () => {
    try {
      preference = parseThemePreference(
        window.localStorage.getItem(THEME_STORAGE_KEY),
      );
    } catch {
      // 저장소가 차단된 창에서는 현재 메모리 값을 보존한다.
    }
  };
  readPreference();
  const resolve = () =>
    resolveTheme(preference, media?.matches ?? false, pathname, enabled);
  let snapshot: ThemeSnapshot = { preference, resolvedTheme: resolve() };

  const publish = () => {
    const resolvedTheme = resolve();
    document.documentElement.dataset.theme = resolvedTheme;
    if (
      snapshot.preference === preference &&
      snapshot.resolvedTheme === resolvedTheme
    )
      return;
    snapshot = { preference, resolvedTheme };
    listeners.forEach((listener) => listener());
  };
  const onSystemChange = () => publish();
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== THEME_STORAGE_KEY) return;
    try {
      if (event.storageArea && event.storageArea !== window.localStorage)
        return;
    } catch {
      return;
    }
    preference = parseThemePreference(
      event.key === null ? null : event.newValue,
    );
    publish();
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      if (listeners.size === 0) {
        readPreference();
        media?.addEventListener('change', onSystemChange);
        window.addEventListener('storage', onStorage);
        publish();
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          media?.removeEventListener('change', onSystemChange);
          window.removeEventListener('storage', onStorage);
        }
      };
    },
    setPreference(next: ThemePreference) {
      if (!enabled) return;
      preference = next;
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // 브라우저 저장소를 사용할 수 없어도 현재 탭에서는 전환한다.
      }
      publish();
    },
    setPathname(next: string) {
      pathname = next;
      publish();
    },
  };
}

let controller: ReturnType<typeof createThemeController> | undefined;
export function getThemeController() {
  controller ??= createThemeController(THEME_ENABLED);
  return controller;
}
