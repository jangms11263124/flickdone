'use client';

import { useEffect } from 'react';
import { restoreSession } from '../stores/session-store';

/** 앱을 열 때 로그인 상태를 되살린다. 루트 레이아웃에 한 번만 둔다 */
export function SessionBootstrap() {
  useEffect(() => {
    void restoreSession();
  }, []);
  return null;
}
