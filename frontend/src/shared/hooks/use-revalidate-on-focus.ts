'use client';

import { useEffect, useState } from 'react';

/** 이 시간 안에 다시 알리지 않는다. 창 전환이 잦아도 요청이 몰리지 않게 한다. */
export const REVALIDATE_MIN_INTERVAL_MS = 5_000;

/**
 * 탭이 다시 보이거나 창이 포커스를 받을 때마다 하나씩 커지는 숫자.
 * 다른 운영자·MES가 바꾼 주문 상태를 알려 주는 신호(SSE)가 명세에 없어서, 화면으로 돌아왔을 때 다시 받는 방식이다.
 * useAsyncResource의 refreshToken에 넘기면 상태·결제·이력을 같은 때에 함께 조용히 다시 받는다.
 */
export function useRevalidateOnFocus() {
  const [token, setToken] = useState(0);
  useEffect(() => {
    let last = Date.now();
    const revalidate = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - last < REVALIDATE_MIN_INTERVAL_MS) return;
      last = now;
      setToken((value) => value + 1);
    };
    document.addEventListener('visibilitychange', revalidate);
    window.addEventListener('focus', revalidate);
    return () => {
      document.removeEventListener('visibilitychange', revalidate);
      window.removeEventListener('focus', revalidate);
    };
  }, []);
  return token;
}
