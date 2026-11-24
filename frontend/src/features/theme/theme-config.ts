export const THEME_STORAGE_KEY = 'flickdone.theme';
export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = Exclude<ThemePreference, 'system'>;

export function parseThemePreference(value: string | null): ThemePreference {
  return value === 'light' || value === 'dark' ? value : 'system';
}

export function resolveTheme(
  preference: ThemePreference,
  systemDark: boolean,
  pathname: string,
): ResolvedTheme {
  if (pathname === '/') return 'dark';
  if (preference !== 'system') return preference;
  return systemDark ? 'dark' : 'light';
}

// HTML 파싱 중 body가 그려지기 전에 실행한다. 사용자 입력을 코드에 삽입하지 않는다.
// 저장소 접근 거부와 matchMedia 미지원은 서로 독립적으로 처리한다.
export const THEME_BOOTSTRAP_SCRIPT = `(() => {
  let preference = 'system';
  try {
    const saved = localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});
    if (saved === 'light' || saved === 'dark') preference = saved;
  } catch {}
  let systemDark = false;
  try { systemDark = matchMedia('(prefers-color-scheme: dark)').matches; } catch {}
  document.documentElement.dataset.theme = location.pathname === '/'
    ? 'dark' : preference === 'system' ? (systemDark ? 'dark' : 'light') : preference;
})();`;
