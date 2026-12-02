'use client';

import { useSyncExternalStore } from 'react';
import { getThemeController, SERVER_THEME } from './theme-store';
import type { ThemePreference } from './theme-config';

const subscribe = (listener: () => void) =>
  getThemeController().subscribe(listener);
const getSnapshot = () => getThemeController().getSnapshot();
const getServerSnapshot = () => SERVER_THEME;

export function useTheme() {
  const snapshot = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getServerSnapshot,
  );
  return {
    ...snapshot,
    setPreference: (preference: ThemePreference) =>
      getThemeController().setPreference(preference),
  };
}
