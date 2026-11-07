'use client';

import { useEffect, useEffectEvent } from 'react';
import { watchQuoteEvents } from '../api/quote-events-api';

/**
 * 견적 변경 신호를 듣는다 (docs/api.md 5장 GET /quotes/{quoteNo}/events). enabled인 동안만 연결하고, 꺼지거나 화면을 떠나면 닫는다.
 * `QUOTE_UPDATED`를 받거나 연결이 열릴 때마다(다시 연결 포함. 그사이 놓친 신호를 메운다) onUpdate를 부른다.
 * onUpdate가 Promise를 돌려주면 끝나기 전에 온 신호는 모아 두었다가 끝난 뒤 한 번만 더 부른다(신호가 몰려도 다시 읽기는 하나씩).
 * 끊기면 다시 연결하고, 없거나 남의 견적(404) · 운영자(403) · 로그인(401)이면 다시 열지 않는다.
 * 신호는 다시 읽기를 앞당길 뿐이라 연결 실패는 화면에 알리지 않는다(분석 중에는 3초 다시 읽기가 따로 있다)
 */
export function useQuoteEvents(
  quoteNo: string,
  enabled: boolean,
  onUpdate: () => unknown,
) {
  const update = useEffectEvent(onUpdate);

  useEffect(() => {
    if (!enabled) return;
    let running = false;
    let queued = false;
    let closed = false;
    const run = () => {
      if (closed) return;
      if (running) {
        queued = true;
        return;
      }
      running = true;
      void Promise.resolve()
        .then(() => update())
        .catch(() => undefined)
        .finally(() => {
          running = false;
          if (!queued) return;
          queued = false;
          run();
        });
    };
    const unwatch = watchQuoteEvents(quoteNo, {
      onOpen: run,
      onEvent: run,
    });
    return () => {
      closed = true;
      unwatch();
    };
  }, [quoteNo, enabled]);
}
