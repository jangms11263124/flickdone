'use client';

import { useCallback, useEffect, useEffectEvent, useState } from 'react';
import type { AsyncResource } from '@/shared/hooks/use-async-resource';
import { fetchAddresses, type AddressBook } from '../api/addresses-api';

/**
 * 내 배송지 목록 (GET /me/addresses). 로그인한 고객 화면(내 정보 · 05-3 주문 확정)에서만 쓴다.
 * - reload(): 불러오는 중으로 되돌리고 다시 받는다(처음 받기 실패의 다시 불러오기)
 * - refresh(): 보이던 목록을 둔 채 다시 받고, 받은 뒤에 끝난다(추가 · 수정 · 삭제 뒤 목록 맞추기). 실패하면 보이던 목록을 둔다
 * - onLoaded: 처음 받았을 때(다시 불러오기 포함) 한 번 부른다(주문 화면의 기본 배송지 채우기)
 */
export function useAddressBook(onLoaded?: (book: AddressBook) => void) {
  const [state, setState] = useState<AsyncResource<AddressBook>>({
    status: 'loading',
  });
  const [attempt, setAttempt] = useState(0);
  const loaded = useEffectEvent((book: AddressBook) => onLoaded?.(book));

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const book = await fetchAddresses(controller.signal);
        if (controller.signal.aborted) return;
        setState({ status: 'ready', data: book, stale: false });
        loaded(book);
      } catch (error) {
        if (!controller.signal.aborted) setState({ status: 'error', error });
      }
    })();
    return () => controller.abort();
  }, [attempt]);

  const reload = useCallback(() => {
    setState({ status: 'loading' });
    setAttempt((value) => value + 1);
  }, []);
  const refresh = useCallback(async () => {
    try {
      const book = await fetchAddresses();
      setState({ status: 'ready', data: book, stale: false });
    } catch {
      setState((current) =>
        current.status === 'ready' ? { ...current, stale: true } : current,
      );
    }
  }, []);

  return { state, reload, refresh };
}
