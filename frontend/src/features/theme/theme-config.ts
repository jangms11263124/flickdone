// 검수 환경에서만 켠다. 공개 전까지 기존 다크 기본값과 화면을 유지한다.
export const THEME_ENABLED = process.env.NEXT_PUBLIC_THEME_ENABLED === 'true';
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
  enabled: boolean,
): ResolvedTheme {
  if (!enabled || pathname === '/') return 'dark';
  return preference === 'system' ? (systemDark ? 'dark' : 'light') : preference;
}

// HTML 파싱 중 body가 그려지기 전에 실행한다. 사용자 입력을 코드에 삽입하지 않는다.
// 저장소 접근 거부와 matchMedia 미지원은 서로 독립적으로 처리한다.
export const THEME_BOOTSTRAP_SCRIPT = `(() => {
  const enabled = ${JSON.stringify(THEME_ENABLED)};
  let preference = 'system';
  try {
    const saved = localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});
    if (saved === 'light' || saved === 'dark') preference = saved;
  } catch {}
  let systemDark = false;
  try { systemDark = matchMedia('(prefers-color-scheme: dark)').matches; } catch {}
  document.documentElement.dataset.theme = !enabled || location.pathname === '/'
    ? 'dark' : preference === 'system' ? (systemDark ? 'dark' : 'light') : preference;
})();`;
